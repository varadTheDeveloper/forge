// Standalone correctness test for TimerScheduler — pure logic, no OS calls,
// so (unlike the IOCP glue that will wrap this) it can be fully verified
// here with g++/clang++ under ASan/UBSan before ever touching Windows.
//
// Not part of the moz.build/mach production build — this is a throwaway
// verification harness, compiled and run directly, the same way
// VectorSmokeTest.cpp was used to verify Vector/Result/MakeUnique earlier.

#include "TimerScheduler.h"

#include <cstdio>
#include <cstdlib>

using namespace forge::core;
using namespace forge::core::platform;

namespace
{

int g_failures = 0;

#define CHECK(cond)                                                          \
    do                                                                       \
    {                                                                        \
        if (!(cond))                                                        \
        {                                                                    \
            std::fprintf(stderr, "CHECK FAILED at %s:%d: %s\n", __FILE__,    \
                          __LINE__, #cond);                                  \
            ++g_failures;                                                    \
        }                                                                    \
    } while (0)

//==============================================================================
// Test 1: one-shot timer fires exactly once and is removed.
//==============================================================================

void Test_OneShotFiresOnceAndIsRemoved()
{
    std::printf("Test_OneShotFiresOnceAndIsRemoved...\n");

    TimerScheduler sched;
    int fireCount = 0;

    auto callback = [](void* userData) noexcept
    {
        ++(*static_cast<int*>(userData));
    };

    Result<TimerId> id = sched.Schedule(0, 100, /*repeat=*/false, callback, &fireCount);
    CHECK(id.HasValue());
    CHECK(sched.Count() == 1);
    CHECK(!sched.Empty());

    // Not due yet at t=50.
    Size fired = sched.PopDue(50);
    CHECK(fired == 0);
    CHECK(fireCount == 0);
    CHECK(sched.Count() == 1);

    // Due at t=100.
    fired = sched.PopDue(100);
    CHECK(fired == 1);
    CHECK(fireCount == 1);
    CHECK(sched.Count() == 0);
    CHECK(sched.Empty());

    // Popping again does nothing — it was removed, not just marked fired.
    fired = sched.PopDue(1000);
    CHECK(fired == 0);
    CHECK(fireCount == 1);
}

//==============================================================================
// Test 2: repeating timer fires multiple times with correctly advancing
// due times (due-time based, not "now + delay" based, so it doesn't drift
// under repeated late polling).
//==============================================================================

void Test_RepeatingTimerAdvancesDueTime()
{
    std::printf("Test_RepeatingTimerAdvancesDueTime...\n");

    TimerScheduler sched;
    int fireCount = 0;

    auto callback = [](void* userData) noexcept
    {
        ++(*static_cast<int*>(userData));
    };

    Result<TimerId> id = sched.Schedule(0, 10, /*repeat=*/true, callback, &fireCount);
    CHECK(id.HasValue());

    // First due at t=10.
    CHECK(sched.PopDue(10) == 1);
    CHECK(fireCount == 1);
    CHECK(sched.Count() == 1); // still scheduled: it repeats

    // Not due again until t=20.
    CHECK(sched.PopDue(15) == 0);
    CHECK(fireCount == 1);

    // Due time is anchored to when it was *due* (10 + 10 = 20), not to when
    // PopDue happened to be called — firing late at t=23 should not shift
    // the next due time to 33, it should still be 30.
    CHECK(sched.PopDue(23) == 1);
    CHECK(fireCount == 2);

    u64 outDelay = 0;
    CHECK(sched.NextDueDelay(23, outDelay));
    CHECK(outDelay == 7); // next due at 30, now is 23 -> 7ms away

    CHECK(sched.PopDue(30) == 1);
    CHECK(fireCount == 3);
    CHECK(sched.Count() == 1);
}

//==============================================================================
// Test 3: cancelling a timer before it's due removes it without firing.
//==============================================================================

void Test_CancelBeforeDue()
{
    std::printf("Test_CancelBeforeDue...\n");

    TimerScheduler sched;
    int fireCount = 0;

    auto callback = [](void* userData) noexcept
    {
        ++(*static_cast<int*>(userData));
    };

    Result<TimerId> id = sched.Schedule(0, 100, /*repeat=*/false, callback, &fireCount);
    CHECK(id.HasValue());

    sched.Cancel(id.Value());
    CHECK(sched.Count() == 0); // cancelled entries don't count
    CHECK(sched.Empty());

    Size fired = sched.PopDue(1000);
    CHECK(fired == 0);
    CHECK(fireCount == 0);

    // Cancelling an unknown/already-gone id is a safe no-op — must not
    // crash or corrupt state; ASan/UBSan will catch it if it does.
    sched.Cancel(TimerId(999999));
    sched.Cancel(id.Value()); // already gone after PopDue swept it
    CHECK(sched.Empty());
}

//==============================================================================
// Test 4: a callback cancels a *different* timer from within PopDue — both
// a not-yet-processed target and an already-fired-and-removed one.
//==============================================================================

struct CancelOtherState
{
    TimerScheduler* sched;
    TimerId otherIdNotYetDue;
    TimerId otherIdAlreadyFired;
    int otherFireCount;
    int selfFireCount;
};

void Test_CancelOtherTimerFromCallback()
{
    std::printf("Test_CancelOtherTimerFromCallback...\n");

    TimerScheduler sched;
    CancelOtherState state{};
    state.sched = &sched;
    state.otherFireCount = 0;
    state.selfFireCount = 0;

    auto otherCallback = [](void* userData) noexcept
    {
        ++static_cast<CancelOtherState*>(userData)->otherFireCount;
    };

    // "already fired" timer: due earlier, fires and is removed before the
    // canceller runs (both due at the same PopDue(100) call, but the
    // canceller is scheduled second so it processes after — see ordering
    // note below; either way Cancel() on an id that's already gone must be
    // a safe no-op).
    Result<TimerId> alreadyFired = sched.Schedule(0, 50, false, otherCallback, &state);
    CHECK(alreadyFired.HasValue());
    state.otherIdAlreadyFired = alreadyFired.Value();

    // "not yet due" timer: due much later, still pending when the
    // canceller runs.
    Result<TimerId> notYetDue = sched.Schedule(0, 5000, false, otherCallback, &state);
    CHECK(notYetDue.HasValue());
    state.otherIdNotYetDue = notYetDue.Value();

    // Fire and remove the "already fired" one first, independently, so it's
    // genuinely gone before the canceller timer runs.
    CHECK(sched.PopDue(50) == 1);
    CHECK(state.otherFireCount == 1);
    CHECK(sched.Count() == 1); // only notYetDue remains

    auto cancellerCallback = [](void* userData) noexcept
    {
        auto* s = static_cast<CancelOtherState*>(userData);
        ++s->selfFireCount;
        s->sched->Cancel(s->otherIdNotYetDue);     // still pending -> cancel it
        s->sched->Cancel(s->otherIdAlreadyFired);   // already gone -> no-op, must not crash
    };

    Result<TimerId> canceller = sched.Schedule(60, 10, false, cancellerCallback, &state);
    CHECK(canceller.HasValue());

    CHECK(sched.PopDue(70) == 1); // only the canceller is due; notYetDue is due at 5060
    CHECK(state.selfFireCount == 1);
    CHECK(sched.Count() == 0); // notYetDue got cancelled inside the callback

    // Confirm notYetDue really never fires, even once its original due time
    // would have passed.
    CHECK(sched.PopDue(6000) == 0);
    CHECK(state.otherFireCount == 1); // unchanged
}

//==============================================================================
// Test 5: a repeating timer cancels *itself* from within its own callback —
// it must not be rescheduled or fire again.
//==============================================================================

struct SelfCancelState
{
    TimerScheduler* sched;
    TimerId selfId;
    int fireCount;
};

void Test_SelfCancelStopsRepeating()
{
    std::printf("Test_SelfCancelStopsRepeating...\n");

    TimerScheduler sched;
    SelfCancelState state{};
    state.sched = &sched;
    state.fireCount = 0;

    auto callback = [](void* userData) noexcept
    {
        auto* s = static_cast<SelfCancelState*>(userData);
        ++s->fireCount;
        if (s->fireCount == 2)
        {
            s->sched->Cancel(s->selfId); // cancel self on the 2nd firing
        }
    };

    Result<TimerId> id = sched.Schedule(0, 10, /*repeat=*/true, callback, &state);
    CHECK(id.HasValue());
    state.selfId = id.Value();

    CHECK(sched.PopDue(10) == 1);
    CHECK(state.fireCount == 1);
    CHECK(sched.Count() == 1); // still repeating

    CHECK(sched.PopDue(20) == 1);
    CHECK(state.fireCount == 2);
    CHECK(sched.Count() == 0); // cancelled itself on this firing

    // Confirm it truly does not fire a 3rd time even far in the future.
    CHECK(sched.PopDue(1000000) == 0);
    CHECK(state.fireCount == 2);
}

//==============================================================================
// Test 6: NextDueDelay reports the minimum across concurrent timers, and
// false when none are pending (including when all remaining are cancelled).
//==============================================================================

void Test_NextDueDelayAcrossConcurrentTimers()
{
    std::printf("Test_NextDueDelayAcrossConcurrentTimers...\n");

    TimerScheduler sched;

    u64 outDelay = 999;
    CHECK(!sched.NextDueDelay(0, outDelay)); // nothing scheduled yet

    auto noop = [](void*) noexcept {};

    Result<TimerId> a = sched.Schedule(0, 500, false, noop, nullptr);
    Result<TimerId> b = sched.Schedule(0, 100, false, noop, nullptr); // earliest
    Result<TimerId> c = sched.Schedule(0, 300, false, noop, nullptr);
    CHECK(a.HasValue() && b.HasValue() && c.HasValue());

    CHECK(sched.NextDueDelay(0, outDelay));
    CHECK(outDelay == 100);

    // Already overdue relative to "now" -> delay clamps to 0, not underflow.
    CHECK(sched.NextDueDelay(150, outDelay));
    CHECK(outDelay == 0);

    // Cancel the earliest; next-earliest (c, due at 300) should now win.
    sched.Cancel(b.Value());
    CHECK(sched.NextDueDelay(0, outDelay));
    CHECK(outDelay == 300);

    // Cancel everything remaining -> no timers pending again.
    sched.Cancel(a.Value());
    sched.Cancel(c.Value());
    CHECK(!sched.NextDueDelay(0, outDelay));
}

//==============================================================================
// Test 7: scheduling a *new* timer from within a callback during PopDue is
// safe even if it forces the backing Vector to reallocate mid-iteration.
//==============================================================================

struct GrowMidIterationState
{
    TimerScheduler* sched;
    int spawnedFireCount;
    int spawnerFireCount;
    int spawnRemaining;
};

void SpawnedCallback(void* userData) noexcept
{
    ++static_cast<GrowMidIterationState*>(userData)->spawnedFireCount;
}

void SpawnerCallback(void* userData) noexcept
{
    auto* s = static_cast<GrowMidIterationState*>(userData);
    ++s->spawnerFireCount;

    // Schedule a batch of new, already-due timers from inside the
    // callback. This forces entries_ to grow (repeatedly, past its
    // current capacity) while PopDue's own iteration index is live — the
    // scenario the forward "re-query Size() each loop check" idiom exists
    // for. If PopDue cached entries_.Size() once at loop entry, these
    // freshly-spawned due timers would silently never be visited this
    // sweep; if the vector reallocated during Schedule() and PopDue held a
    // dangling reference/pointer into the old buffer, ASan would catch it.
    for (int i = 0; i < 64; ++i)
    {
        Result<TimerId> r = s->sched->Schedule(0, 0, false, &SpawnedCallback, s);
        (void)r;
    }
}

void Test_ScheduleFromCallbackDuringPopDue()
{
    std::printf("Test_ScheduleFromCallbackDuringPopDue...\n");

    TimerScheduler sched;
    GrowMidIterationState state{};
    state.sched = &sched;
    state.spawnedFireCount = 0;
    state.spawnerFireCount = 0;
    state.spawnRemaining = 0;

    Result<TimerId> spawner = sched.Schedule(0, 0, /*repeat=*/false, &SpawnerCallback, &state);
    CHECK(spawner.HasValue());

    // A single PopDue sweep: the spawner fires first (it was scheduled
    // first, so IndexOf/PopDue visits it first), spawning 64 new due
    // timers mid-sweep. All 64 must still be visited and fired within this
    // same PopDue call, since they're already due at nowMs=0.
    Size fired = sched.PopDue(0);

    CHECK(state.spawnerFireCount == 1);
    CHECK(state.spawnedFireCount == 64);
    CHECK(fired == 65); // spawner + all 64 spawned
    CHECK(sched.Empty());
    CHECK(sched.Count() == 0);
}

//==============================================================================
// Test 8 (Phase 10.3): due timers fire in order of due time, and timers due
// at the same time in the order they were scheduled. Swap-removal used to
// scramble this: three timers due together, behind one not yet due, fired
// in reverse (found by tests/web-abort.js, "AbortSignal timeouts fire in
// order").
//==============================================================================

struct OrderState
{
    char order[16];
    int count;
};

template <char Tag>
void RecordOrder(void* userData) noexcept
{
    auto* s = static_cast<OrderState*>(userData);
    if (s->count < 15)
    {
        s->order[s->count++] = Tag;
        s->order[s->count] = '\0';
    }
}

bool SameText(const char* a, const char* b)
{
    while (*a != '\0' && *a == *b)
    {
        ++a;
        ++b;
    }
    return *a == *b;
}

void Test_DueTimersFireInOrder()
{
    std::printf("Test_DueTimersFireInOrder...\n");

    {
        TimerScheduler sched;
        OrderState state{};
        CHECK(sched.Schedule(0, 1000, false, &RecordOrder<'x'>, &state).HasValue());
        CHECK(sched.Schedule(0, 5, false, &RecordOrder<'1'>, &state).HasValue());
        CHECK(sched.Schedule(0, 5, false, &RecordOrder<'2'>, &state).HasValue());
        CHECK(sched.Schedule(0, 5, false, &RecordOrder<'3'>, &state).HasValue());
        CHECK(sched.PopDue(10) == 3);
        CHECK(SameText(state.order, "123"));  // vector order gave "132"
        CHECK(sched.Count() == 1);
    }

    {
        // Earlier due time first, whatever the scheduling order.
        TimerScheduler sched;
        OrderState state{};
        CHECK(sched.Schedule(0, 30, false, &RecordOrder<'c'>, &state).HasValue());
        CHECK(sched.Schedule(0, 10, false, &RecordOrder<'a'>, &state).HasValue());
        CHECK(sched.Schedule(0, 20, false, &RecordOrder<'b'>, &state).HasValue());
        CHECK(sched.Schedule(0, 10, true, &RecordOrder<'r'>, &state).HasValue());
        // r (repeating, due at 10) fires once here, after a (same due time,
        // scheduled earlier), even though it is due again at 20 and 30.
        CHECK(sched.PopDue(50) == 4);
        CHECK(SameText(state.order, "arbc"));
        CHECK(sched.Count() == 1);
    }
}

//==============================================================================
// Randomized deadlines, duplicate deadlines, eager cancellation, and
// incremental sweeps. The reference order is computed independently by
// scanning the original registration sequence for each deadline.
//==============================================================================

struct HeapOrderProbe
{
    Size* output;
    Size* written;
    Size capacity;
    Size registration;
    u64 deadline;
    TimerId id;
    bool live;
};

void HeapRecordRegistration(void* userData) noexcept
{
    auto* probe = static_cast<HeapOrderProbe*>(userData);

    CHECK(probe->live);
    CHECK(*probe->written < probe->capacity);

    if (*probe->written < probe->capacity)
    {
        probe->output[*probe->written] = probe->registration;
        ++(*probe->written);
    }
}

u64 HeapNextRandom(u64& state) noexcept
{
    state ^= state << 13;
    state ^= state >> 7;
    state ^= state << 17;
    return state;
}

void Test_HeapRandomizedOrdering()
{
    std::printf("Test_HeapRandomizedOrdering...\n");

    constexpr Size timerCount = 2048;
    constexpr u64 deadlineCount = 97;

    TimerScheduler sched;
    HeapOrderProbe probes[timerCount]{};
    Size output[timerCount]{};
    Size written = 0;
    Size liveCount = 0;
    u64 random = 0xD1B54A32D192ED03ULL;

    for (Size index = 0; index < timerCount; ++index)
    {
        HeapOrderProbe& probe = probes[index];
        probe.output = output;
        probe.written = &written;
        probe.capacity = timerCount;
        probe.registration = index;
        probe.deadline = HeapNextRandom(random) % deadlineCount;

        Result<TimerId> id = sched.Schedule(
            0, probe.deadline, false, &HeapRecordRegistration, &probe);

        CHECK(id.HasValue());

        if (id.HasError())
        {
            return;
        }

        probe.id = id.Value();
        probe.live = true;
        ++liveCount;

        // Interleave arbitrary removals with growth so the replacement
        // entry sometimes has to move upward and sometimes downward.
        if (index != 0 && (HeapNextRandom(random) & 3) == 0)
        {
            const Size victim = static_cast<Size>(
                HeapNextRandom(random) % (index + 1));

            sched.Cancel(probes[victim].id);

            if (probes[victim].live)
            {
                probes[victim].live = false;
                --liveCount;
            }
        }

        CHECK(sched.Count() == liveCount);
    }

    for (Size attempt = 0; attempt < timerCount / 2; ++attempt)
    {
        const Size victim = static_cast<Size>(
            HeapNextRandom(random) % timerCount);

        sched.Cancel(probes[victim].id);
        sched.Cancel(probes[victim].id);

        if (probes[victim].live)
        {
            probes[victim].live = false;
            --liveCount;
        }
    }

    CHECK(sched.Count() == liveCount);

    Size checked = 0;

    for (u64 now = 0; now < deadlineCount; ++now)
    {
        Size expectedFired = 0;
        u64 earliest = deadlineCount;

        for (Size index = 0; index < timerCount; ++index)
        {
            const HeapOrderProbe& probe = probes[index];

            if (!probe.live)
            {
                continue;
            }

            if (probe.deadline < earliest)
            {
                earliest = probe.deadline;
            }

            if (probe.deadline == now)
            {
                ++expectedFired;
            }
        }

        u64 delay = 123456;
        const bool found = sched.NextDueDelay(now, delay);

        CHECK(found == (liveCount != 0));

        if (liveCount != 0)
        {
            CHECK(earliest >= now);
            CHECK(delay == earliest - now);
        }
        else
        {
            CHECK(delay == 123456);
        }

        CHECK(sched.PopDue(now) == expectedFired);
        CHECK(written == checked + expectedFired);

        for (Size index = 0; index < timerCount; ++index)
        {
            HeapOrderProbe& probe = probes[index];

            if (probe.live && probe.deadline == now)
            {
                CHECK(checked < written);

                if (checked < written)
                {
                    CHECK(output[checked] == index);
                }

                ++checked;
                probe.live = false;
                --liveCount;
            }
        }

        CHECK(sched.Count() == liveCount);
        CHECK(sched.Empty() == (liveCount == 0));
        CHECK(sched.PopDue(now) == 0);
    }

    CHECK(checked == written);
    CHECK(sched.Empty());
}

//==============================================================================
// Arbitrary heap removal must repair upward as well as downward.
//==============================================================================

void Test_HeapCancellationRepair()
{
    std::printf("Test_HeapCancellationRepair...\n");

    TimerScheduler sched;
    OrderState state{};

    // In insertion order these form the heap [1, 10, 2, 11, 12, 3, 4].
    // Removing 12 replaces it with 4, which must rise above 10.
    Result<TimerId> a = sched.Schedule(0, 1, false, &RecordOrder<'a'>, &state);
    Result<TimerId> b = sched.Schedule(0, 10, false, &RecordOrder<'b'>, &state);
    Result<TimerId> c = sched.Schedule(0, 2, false, &RecordOrder<'c'>, &state);
    Result<TimerId> d = sched.Schedule(0, 11, false, &RecordOrder<'d'>, &state);
    Result<TimerId> e = sched.Schedule(0, 12, false, &RecordOrder<'e'>, &state);
    Result<TimerId> f = sched.Schedule(0, 3, false, &RecordOrder<'f'>, &state);
    Result<TimerId> g = sched.Schedule(0, 4, false, &RecordOrder<'g'>, &state);

    const bool scheduled =
        a.HasValue() && b.HasValue() && c.HasValue() && d.HasValue() &&
        e.HasValue() && f.HasValue() && g.HasValue();

    CHECK(scheduled);

    if (!scheduled)
    {
        return;
    }

    sched.Cancel(e.Value());
    sched.Cancel(e.Value());

    CHECK(sched.Count() == 6);
    CHECK(sched.PopDue(4) == 4);
    CHECK(SameText(state.order, "acfg"));

    u64 delay = 0;
    CHECK(sched.NextDueDelay(4, delay));
    CHECK(delay == 6);

    sched.Cancel(b.Value());

    CHECK(sched.Count() == 1);
    CHECK(sched.NextDueDelay(4, delay));
    CHECK(delay == 7);
    CHECK(sched.PopDue(11) == 1);
    CHECK(SameText(state.order, "acfgd"));
    CHECK(sched.Empty());
}

//==============================================================================
// Deferred repeats must be visible to Count(), Empty(), NextDueDelay(),
// and Cancel() even when the active heap becomes empty.
//==============================================================================

struct HeapDeferredQueryState
{
    TimerScheduler* sched;
    TimerId first;
    TimerId second;
    TimerId future;
    int firstCalls;
    int secondCalls;
    int unexpectedCalls;
};

void HeapUnexpectedTimer(void* userData) noexcept
{
    ++static_cast<HeapDeferredQueryState*>(userData)->unexpectedCalls;
}

void HeapFirstDeferred(void* userData) noexcept
{
    auto* state = static_cast<HeapDeferredQueryState*>(userData);
    ++state->firstCalls;

    u64 delay = 999;

    CHECK(state->sched->Count() == 3);
    CHECK(!state->sched->Empty());

    // The second repeat remains eligible and is already due.
    CHECK(state->sched->NextDueDelay(10, delay));
    CHECK(delay == 0);

    // Nested dispatch cannot consume the second repeat or future timer.
    CHECK(state->sched->PopDue(1000) == 0);
    CHECK(state->secondCalls == 0);
    CHECK(state->unexpectedCalls == 0);
    CHECK(state->sched->Count() == 3);
}

void HeapSecondDeferred(void* userData) noexcept
{
    auto* state = static_cast<HeapDeferredQueryState*>(userData);
    ++state->secondCalls;

    u64 delay = 999;

    // The live deadlines are 12, 20, and 100. The earliest deadline
    // belongs to the first repeat, behind the second in the suffix.
    CHECK(state->sched->Count() == 3);
    CHECK(state->sched->NextDueDelay(10, delay));
    CHECK(delay == 2);

    state->sched->Cancel(state->future);

    // There are now no active heap entries, but two live repeats.
    CHECK(state->sched->Count() == 2);
    CHECK(!state->sched->Empty());
    CHECK(state->sched->NextDueDelay(10, delay));
    CHECK(delay == 2);

    state->sched->Cancel(state->first);
    state->sched->Cancel(state->first);

    CHECK(state->sched->Count() == 1);
    CHECK(state->sched->NextDueDelay(10, delay));
    CHECK(delay == 10);

    state->sched->Cancel(state->second);

    CHECK(state->sched->Empty());
    CHECK(state->sched->Count() == 0);

    delay = 987654;
    CHECK(!state->sched->NextDueDelay(10, delay));
    CHECK(delay == 987654);
    CHECK(state->sched->PopDue(1000) == 0);
}

void Test_HeapDeferredQueriesAndCancellation()
{
    std::printf("Test_HeapDeferredQueriesAndCancellation...\n");

    TimerScheduler sched;
    HeapDeferredQueryState state{};
    state.sched = &sched;

    Result<TimerId> first =
        sched.Schedule(0, 6, true, &HeapFirstDeferred, &state);
    Result<TimerId> second =
        sched.Schedule(0, 10, true, &HeapSecondDeferred, &state);
    Result<TimerId> future =
        sched.Schedule(0, 100, false, &HeapUnexpectedTimer, &state);

    const bool scheduled =
        first.HasValue() && second.HasValue() && future.HasValue();

    CHECK(scheduled);

    if (!scheduled)
    {
        return;
    }

    state.first = first.Value();
    state.second = second.Value();
    state.future = future.Value();

    CHECK(sched.PopDue(10) == 2);
    CHECK(state.firstCalls == 1);
    CHECK(state.secondCalls == 1);
    CHECK(state.unexpectedCalls == 0);
    CHECK(sched.Empty());
    CHECK(sched.PopDue(1000) == 0);

    // The outer sweep must have released its non-reentrancy guard.
    CHECK(sched.Schedule(1000, 0, false, &HeapUnexpectedTimer, &state).HasValue());
    CHECK(sched.PopDue(1000) == 1);
    CHECK(state.unexpectedCalls == 1);
    CHECK(sched.Empty());
}

//==============================================================================
// Overdue repeat cadence, zero intervals, and ordering across successive
// sweeps at an unchanged clock value.
//==============================================================================

void Test_HeapOverdueRepeatCadence()
{
    std::printf("Test_HeapOverdueRepeatCadence...\n");

    TimerScheduler sched;
    OrderState state{};

    Result<TimerId> periodic =
        sched.Schedule(0, 5, true, &RecordOrder<'p'>, &state);
    Result<TimerId> zero =
        sched.Schedule(0, 0, true, &RecordOrder<'z'>, &state);
    Result<TimerId> once =
        sched.Schedule(0, 10, false, &RecordOrder<'o'>, &state);

    const bool scheduled =
        periodic.HasValue() && zero.HasValue() && once.HasValue();

    CHECK(scheduled);

    if (!scheduled)
    {
        return;
    }

    // p advances to 10 but must wait for another sweep. The one-shot
    // at 10 still fires during this sweep.
    CHECK(sched.PopDue(20) == 3);
    CHECK(SameText(state.order, "zpo"));
    CHECK(sched.Count() == 2);

    u64 delay = 999;
    CHECK(sched.NextDueDelay(20, delay));
    CHECK(delay == 0);

    CHECK(sched.PopDue(20) == 2);
    CHECK(SameText(state.order, "zpozp"));

    CHECK(sched.PopDue(20) == 2);
    CHECK(SameText(state.order, "zpozpzp"));

    CHECK(sched.PopDue(20) == 2);
    CHECK(SameText(state.order, "zpozpzpzp"));

    // p is now due at 25. Only the zero-interval repeat remains due.
    CHECK(sched.PopDue(20) == 1);
    CHECK(SameText(state.order, "zpozpzpzpz"));

    sched.Cancel(zero.Value());

    CHECK(sched.NextDueDelay(20, delay));
    CHECK(delay == 5);
    CHECK(sched.PopDue(24) == 0);
    CHECK(sched.PopDue(25) == 1);
    CHECK(SameText(state.order, "zpozpzpzpzp"));

    sched.Cancel(periodic.Value());
    CHECK(sched.Empty());
}

//==============================================================================
// Same-time callbacks insert both one-shots and repeats while several
// repeats are deferred. Cancellation touches the active heap, an older
// deferred repeat, the currently firing repeat, and a newly inserted id.
//==============================================================================

struct HeapMutationState
{
    TimerScheduler* sched;
    OrderState order;
    TimerId first;
    TimerId second;
    TimerId pending;
    TimerId spawnedRepeat;
    int spawnedRepeatCalls;
};

void HeapSpawnedRepeat(void* userData) noexcept
{
    auto* state = static_cast<HeapMutationState*>(userData);

    RecordOrder<'r'>(&state->order);
    ++state->spawnedRepeatCalls;

    u64 delay = 999;
    CHECK(state->sched->NextDueDelay(50, delay));
    CHECK(delay == 0);

    if (state->spawnedRepeatCalls == 2)
    {
        state->sched->Cancel(state->spawnedRepeat);
        CHECK(state->sched->Empty());
    }
}

void HeapMutationFirst(void* userData) noexcept
{
    auto* state = static_cast<HeapMutationState*>(userData);
    RecordOrder<'a'>(&state->order);

    CHECK(state->sched->Schedule(
        50, 0, false, &RecordOrder<'d'>, &state->order).HasValue());

    CHECK(state->sched->Count() == 5);
}

void HeapMutationSecond(void* userData) noexcept
{
    auto* state = static_cast<HeapMutationState*>(userData);
    RecordOrder<'b'>(&state->order);

    // Both a and b are deferred. c, x, and d are still eligible.
    CHECK(state->sched->Count() == 5);

    state->sched->Cancel(state->pending);
    CHECK(state->sched->Count() == 4);

    Result<TimerId> removed = state->sched->Schedule(
        50, 0, false, &RecordOrder<'x'>, &state->order);

    CHECK(removed.HasValue());

    if (removed.HasValue())
    {
        state->sched->Cancel(removed.Value());
    }

    Result<TimerId> repeat = state->sched->Schedule(
        50, 0, true, &HeapSpawnedRepeat, state);

    CHECK(repeat.HasValue());

    if (repeat.HasValue())
    {
        state->spawnedRepeat = repeat.Value();
    }

    state->sched->Cancel(state->first);
    state->sched->Cancel(state->second);

    CHECK(state->sched->Count() == 3);
    CHECK(state->sched->PopDue(50) == 0);
    CHECK(SameText(state->order.order, "ab"));

    CHECK(state->sched->Schedule(
        50, 0, false, &RecordOrder<'e'>, &state->order).HasValue());
}

void Test_HeapSameTimeMutations()
{
    std::printf("Test_HeapSameTimeMutations...\n");

    TimerScheduler sched;
    HeapMutationState state{};
    state.sched = &sched;

    Result<TimerId> first =
        sched.Schedule(50, 0, true, &HeapMutationFirst, &state);
    Result<TimerId> second =
        sched.Schedule(50, 0, true, &HeapMutationSecond, &state);
    Result<TimerId> third =
        sched.Schedule(50, 0, false, &RecordOrder<'c'>, &state.order);
    Result<TimerId> pending =
        sched.Schedule(50, 0, false, &RecordOrder<'x'>, &state.order);

    const bool scheduled =
        first.HasValue() && second.HasValue() &&
        third.HasValue() && pending.HasValue();

    CHECK(scheduled);

    if (!scheduled)
    {
        return;
    }

    state.first = first.Value();
    state.second = second.Value();
    state.pending = pending.Value();

    CHECK(sched.PopDue(50) == 6);
    CHECK(SameText(state.order.order, "abcdre"));
    CHECK(state.spawnedRepeatCalls == 1);
    CHECK(sched.Count() == 1);

    CHECK(sched.PopDue(50) == 1);
    CHECK(SameText(state.order.order, "abcdrer"));
    CHECK(state.spawnedRepeatCalls == 2);
    CHECK(sched.Empty());
}

//==============================================================================
// Sustained high churn: many zero-interval repeats, repeated vector growth
// from callbacks, same-deadline FIFO ordering, eager cancellation, and
// reinsertion of surviving deferred repeats over multiple sweeps.
//==============================================================================

constexpr Size heapChurnRepeatCount = 128;
constexpr Size heapChurnBatchSize = 16;
constexpr Size heapChurnSweepCount = 12;

struct HeapChurnState;

struct HeapChurnRepeat
{
    HeapChurnState* state;
    Size registration;
    TimerId id;
    Size calls;
    bool live;
};

struct HeapChurnChild
{
    HeapChurnState* state;
    Size registration;
    bool cancelled;
};

struct HeapChurnState
{
    TimerScheduler* sched;
    HeapChurnRepeat repeats[heapChurnRepeatCount];
    HeapChurnChild children[heapChurnRepeatCount * heapChurnBatchSize];
    Size sweep;
    Size liveRepeats;
    Size nextRepeat;
    Size repeatCalls;
    Size childrenScheduled;
    Size childrenCancelled;
    Size childrenFired;
    Size nextChild;
    Size futureCalls;
};

void HeapChurnFutureCallback(void* userData) noexcept
{
    ++static_cast<HeapChurnState*>(userData)->futureCalls;
}

void HeapChurnChildCallback(void* userData) noexcept
{
    auto* child = static_cast<HeapChurnChild*>(userData);
    HeapChurnState& state = *child->state;

    CHECK(!child->cancelled);

    while (state.nextChild < state.childrenScheduled &&
           state.children[state.nextChild].cancelled)
    {
        ++state.nextChild;
    }

    CHECK(child->registration == state.nextChild);
    ++state.nextChild;
    ++state.childrenFired;

    // Every original repeat has a lower id than any child.
    CHECK(state.nextRepeat == heapChurnRepeatCount);

    if (state.childrenFired == 1)
    {
        CHECK(state.sched->PopDue(10000) == 0);
        CHECK(state.futureCalls == 0);
    }
}

void HeapChurnRepeatCallback(void* userData) noexcept
{
    auto* repeat = static_cast<HeapChurnRepeat*>(userData);
    HeapChurnState& state = *repeat->state;

    CHECK(repeat->live);
    CHECK(repeat->calls == state.sweep);
    CHECK(state.childrenFired == 0);

    while (state.nextRepeat < heapChurnRepeatCount &&
           !state.repeats[state.nextRepeat].live)
    {
        ++state.nextRepeat;
    }

    CHECK(repeat->registration == state.nextRepeat);

    ++state.nextRepeat;
    ++repeat->calls;
    ++state.repeatCalls;

    for (Size index = 0; index < heapChurnBatchSize; ++index)
    {
        const Size slot = state.childrenScheduled;

        if (slot >= heapChurnRepeatCount * heapChurnBatchSize)
        {
            CHECK(false);
            return;
        }

        HeapChurnChild& child = state.children[slot];
        child.state = &state;
        child.registration = slot;
        child.cancelled = false;

        Result<TimerId> id = state.sched->Schedule(
            100, 0, false, &HeapChurnChildCallback, &child);

        CHECK(id.HasValue());

        if (id.HasError())
        {
            return;
        }

        ++state.childrenScheduled;

        // Remove newly inserted heap entries while the deferred suffix
        // is repeatedly displaced by subsequent insertions.
        if ((slot + state.sweep) % 7 == 0)
        {
            state.sched->Cancel(id.Value());
            child.cancelled = true;
            ++state.childrenCancelled;
        }
    }

    // Retire a different group of repeats on each sweep. Keep the
    // final registration live so every sweep has a stable last repeat.
    if (repeat->registration + 1 < heapChurnRepeatCount &&
        repeat->registration % (heapChurnSweepCount + 1) == state.sweep)
    {
        state.sched->Cancel(repeat->id);
        repeat->live = false;
        --state.liveRepeats;
    }

    CHECK(state.sched->Count() ==
          state.liveRepeats + 1 +
          state.childrenScheduled - state.childrenCancelled);

    u64 delay = 999;
    CHECK(state.sched->NextDueDelay(100, delay));
    CHECK(delay == 0);
}

void Test_HeapSustainedChurn()
{
    std::printf("Test_HeapSustainedChurn...\n");

    TimerScheduler sched;
    HeapChurnState state{};
    state.sched = &sched;

    Result<TimerId> future =
        sched.Schedule(100, 900, false, &HeapChurnFutureCallback, &state);

    CHECK(future.HasValue());

    if (future.HasError())
    {
        return;
    }

    for (Size index = 0; index < heapChurnRepeatCount; ++index)
    {
        HeapChurnRepeat& repeat = state.repeats[index];
        repeat.state = &state;
        repeat.registration = index;

        Result<TimerId> id =
            sched.Schedule(100, 0, true, &HeapChurnRepeatCallback, &repeat);

        CHECK(id.HasValue());

        if (id.HasError())
        {
            return;
        }

        repeat.id = id.Value();
        repeat.live = true;
        ++state.liveRepeats;
    }

    for (Size sweep = 0; sweep < heapChurnSweepCount; ++sweep)
    {
        state.sweep = sweep;
        state.nextRepeat = 0;
        state.repeatCalls = 0;
        state.childrenScheduled = 0;
        state.childrenCancelled = 0;
        state.childrenFired = 0;
        state.nextChild = 0;

        const Size expectedRepeats = state.liveRepeats;
        const Size fired = sched.PopDue(100);

        CHECK(state.repeatCalls == expectedRepeats);
        CHECK(state.childrenScheduled == expectedRepeats * heapChurnBatchSize);
        CHECK(state.childrenFired ==
              state.childrenScheduled - state.childrenCancelled);
        CHECK(fired == expectedRepeats + state.childrenFired);
        CHECK(state.futureCalls == 0);
        CHECK(sched.Count() == state.liveRepeats + 1);

        for (Size index = 0; index < heapChurnRepeatCount; ++index)
        {
            const HeapChurnRepeat& repeat = state.repeats[index];

            if (repeat.live)
            {
                CHECK(repeat.calls == sweep + 1);
            }
        }

        u64 delay = 999;
        CHECK(sched.NextDueDelay(100, delay));
        CHECK(delay == 0);
        CHECK(sched.PopDue(99) == 0);
    }

    for (Size index = 0; index < heapChurnRepeatCount; ++index)
    {
        sched.Cancel(state.repeats[index].id);
    }

    CHECK(sched.Count() == 1);

    u64 delay = 0;
    CHECK(sched.NextDueDelay(100, delay));
    CHECK(delay == 900);
    CHECK(sched.PopDue(999) == 0);
    CHECK(sched.PopDue(1000) == 1);
    CHECK(state.futureCalls == 1);
    CHECK(sched.Empty());
}

//==============================================================================
// Large batches exercise the dispatch path without explicit cancellation
// or callback-side queries. No wall-clock threshold is imposed.
//==============================================================================

struct HeapBatchState
{
    Size calls;
};

void HeapBatchCallback(void* userData) noexcept
{
    ++static_cast<HeapBatchState*>(userData)->calls;
}

void Test_HeapLargeBatches()
{
    std::printf("Test_HeapLargeBatches...\n");

    constexpr Size batchSize = 32768;

    TimerScheduler sched;
    HeapBatchState state{};

    // Descending deadlines force repeated upward heap repairs.
    for (Size index = 0; index < batchSize; ++index)
    {
        Result<TimerId> id = sched.Schedule(
            0,
            static_cast<u64>(batchSize - index),
            false,
            &HeapBatchCallback,
            &state);

        CHECK(id.HasValue());

        if (id.HasError())
        {
            return;
        }
    }

    CHECK(sched.Count() == batchSize);
    CHECK(sched.PopDue(0) == 0);
    CHECK(sched.PopDue(batchSize / 2) == batchSize / 2);
    CHECK(state.calls == batchSize / 2);
    CHECK(sched.Count() == batchSize / 2);

    u64 delay = 0;
    CHECK(sched.NextDueDelay(batchSize / 2, delay));
    CHECK(delay == 1);

    CHECK(sched.PopDue(batchSize) == batchSize / 2);
    CHECK(state.calls == batchSize);
    CHECK(sched.Empty());

    // Reuse the scheduler with a large equal-deadline repeat population.
    state.calls = 0;

    for (Size index = 0; index < batchSize; ++index)
    {
        Result<TimerId> id =
            sched.Schedule(0, 0, true, &HeapBatchCallback, &state);

        CHECK(id.HasValue());

        if (id.HasError())
        {
            return;
        }
    }

    for (Size sweep = 1; sweep <= 3; ++sweep)
    {
        CHECK(sched.PopDue(0) == batchSize);
        CHECK(state.calls == batchSize * sweep);
        CHECK(sched.Count() == batchSize);
        CHECK(sched.NextDueDelay(0, delay));
        CHECK(delay == 0);
    }
}

void Test_HeapRegressions()
{
    TimerScheduler scheduler;
    const auto callback = [](void*) noexcept {};
    constexpr u64 last = ~u64{0};
    CHECK(scheduler.Schedule(0, 1, false, nullptr, nullptr).HasError());
    CHECK(scheduler.Schedule(last, 1, false, callback, nullptr).HasError());
    CHECK(scheduler.Empty());
    CHECK(scheduler.Schedule(last - 3, 2, true, callback, nullptr).HasValue());
    CHECK(scheduler.PopDue(last - 1) == 1);
    u64 delay = 0;
    CHECK(scheduler.NextDueDelay(last - 1, delay) && delay == 1);
    CHECK(scheduler.PopDue(last - 1) == 0);
    CHECK(scheduler.PopDue(last) == 1);

    Test_HeapRandomizedOrdering();
    Test_HeapCancellationRepair();
    Test_HeapDeferredQueriesAndCancellation();
    Test_HeapOverdueRepeatCadence();
    Test_HeapSameTimeMutations();
    Test_HeapSustainedChurn();
    Test_HeapLargeBatches();
}

} // namespace

int main()
{
    Test_OneShotFiresOnceAndIsRemoved();
    Test_RepeatingTimerAdvancesDueTime();
    Test_CancelBeforeDue();
    Test_CancelOtherTimerFromCallback();
    Test_SelfCancelStopsRepeating();
    Test_NextDueDelayAcrossConcurrentTimers();
    Test_ScheduleFromCallbackDuringPopDue();
    Test_DueTimersFireInOrder();
    Test_HeapRegressions();

    if (g_failures == 0)
    {
        std::printf("ALL TESTS PASSED\n");
        return 0;
    }

    std::printf("%d CHECK(S) FAILED\n", g_failures);
    return 1;
}
