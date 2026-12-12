#pragma once

#include "../Types.h"
#include "../Result.h"
#include "../memory/Vector.h"

namespace forge::core::platform
{

using TimerId = u64;
using TimerCallback = void (*)(void* userData);

/// Pure timer bookkeeping: no OS calls, no threading, no I/O.
///
/// An IoLoop backend (IocpLoop today, an epoll/io_uring backend later)
/// wraps this to decide how long to block waiting for the next OS event,
/// and calls PopDue() after waking to find out what fired.
///
/// Time is an opaque "milliseconds since some fixed point" u64. The
/// caller picks the clock (steady_clock in practice) and must pass
/// consistent values into Schedule()/PopDue()/NextDueDelay().
class TimerScheduler
{
public:

    TimerScheduler() = default;

    TimerScheduler(const TimerScheduler&) = delete;
    TimerScheduler& operator=(const TimerScheduler&) = delete;

    /// Registers a timer due at `nowMs + delayMs`. If `repeat` is true it
    /// keeps firing every `delayMs` (measured from when it was due, not
    /// from when PopDue() happened to run) until Cancel()'d.
    ///
    /// A null callback is invalid. Initial deadlines and exhausted ids
    /// report Overflow. A repeat's next deadline saturates at the maximum
    /// clock value. The scheduler must outlive callbacks, which cannot throw.
    /// Safe to call from a callback. A newly scheduled timer that is
    /// already due is eligible to fire during the current PopDue() call.
    /// Allocation failure leaves all existing timers and the next timer
    /// id unchanged.
    [[nodiscard]]
    Result<TimerId> Schedule(
        u64 nowMs,
        u64 delayMs,
        bool repeat,
        TimerCallback callback,
        void* userData) noexcept;

    /// No-op if `id` doesn't exist or already fired-and-was-one-shot.
    /// Safe to call from inside a callback currently running via PopDue()
    /// for a different timer id, or for its own id (a repeating timer
    /// cancelling itself during its own callback will not be
    /// rescheduled).
    ///
    /// Linear lookup followed by immediate removal.
    void Cancel(TimerId id) noexcept;

    [[nodiscard]]
    bool Empty() const noexcept;

    [[nodiscard]]
    Size Count() const noexcept;

    /// Writes the number of milliseconds until the next timer is due
    /// (0 if one is already overdue) into `outDelayMs` and returns true.
    /// Returns false (leaving `outDelayMs` untouched) if there are no
    /// timers at all.
    ///
    /// Includes repeating timers that already fired during the current
    /// PopDue() call, using their advanced deadlines. Constant time
    /// outside dispatch.
    [[nodiscard]]
    bool NextDueDelay(u64 nowMs, u64& outDelayMs) const noexcept;

    /// Invokes every timer due at or before `nowMs`, removing one-shot
    /// timers and rescheduling repeating ones. Timers fire in order of
    /// due time, breaking ties by scheduling order. A repeating timer
    /// fires at most once per call, even with a zero interval or when
    /// several periods overdue.
    ///
    /// Callbacks may schedule and cancel timers, including themselves.
    /// A nested PopDue() on this scheduler returns zero without firing
    /// timers or changing the outer sweep.
    ///
    /// Dispatch itself performs no allocations. Schedule() called by a
    /// callback may still need to grow the backing vector.
    /// Returns the number of callbacks invoked.
    Size PopDue(u64 nowMs) noexcept;

private:

    struct Entry
    {
        TimerId id{0};
        u64 dueMs{0};
        u64 delayMs{0};
        bool repeat{false};
        TimerCallback callback{nullptr};
        void* userData{nullptr};
    };

    [[nodiscard]]
    static bool Earlier(const Entry& lhs, const Entry& rhs) noexcept;

    [[nodiscard]]
    Size IndexOf(TimerId id) const noexcept;

    void SiftUp(Size index) noexcept;
    void SiftDown(Size index) noexcept;

    // Removes an entry from the heap prefix, leaving a vacant slot at
    // the new heap boundary. The caller must fill or erase that slot
    // before exposing the scheduler to a callback.
    void RemoveFromHeap(Size index) noexcept;

    // Removes a slot outside the heap prefix by moving the vector's
    // last entry into it. Deferred entries need no particular order.
    void EraseTailSlot(Size index) noexcept;

    // [0, heapSize_) is a binary min heap ordered by (dueMs, id).
    // [heapSize_, entries_.Size()) contains live repeating timers that
    // already fired in the current sweep, with their deadlines advanced.
    // Outside PopDue() the deferred suffix is always empty.
    //
    // Every live timer occupies exactly one slot, including during a
    // callback. No cancelled entries or dispatch-time side buffers.
    Vector<Entry> entries_;
    Size heapSize_{0};
    TimerId nextId_{1};
    bool dispatching_{false};
};

} // namespace forge::core::platform
