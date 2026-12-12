#include "TimerScheduler.h"

#include <utility>

namespace forge::core::platform
{

bool TimerScheduler::Earlier(const Entry& lhs, const Entry& rhs) noexcept
{
    return lhs.dueMs < rhs.dueMs ||
           (lhs.dueMs == rhs.dueMs && lhs.id < rhs.id);
}

Size TimerScheduler::IndexOf(TimerId id) const noexcept
{
    const Size count = entries_.Size();

    for (Size index = 0; index < count; ++index)
    {
        if (entries_[index].id == id)
        {
            return index;
        }
    }

    return count;
}

void TimerScheduler::SiftUp(Size index) noexcept
{
    if (index == 0)
    {
        return;
    }

    Size parent = (index - 1) / 2;

    if (!Earlier(entries_[index], entries_[parent]))
    {
        return;
    }

    Entry entry = std::move(entries_[index]);

    // Move each displaced parent down once, then fill the final hole.
    do
    {
        entries_[index] = std::move(entries_[parent]);
        index = parent;

        if (index == 0)
        {
            break;
        }

        parent = (index - 1) / 2;
    }
    while (Earlier(entry, entries_[parent]));

    entries_[index] = std::move(entry);
}

void TimerScheduler::SiftDown(Size index) noexcept
{
    // Only indices below heapSize_ / 2 have children. Testing this
    // before computing 2 * index + 1 also keeps the arithmetic in range.
    const Size firstLeaf = heapSize_ / 2;

    if (index >= firstLeaf)
    {
        return;
    }

    Entry entry = std::move(entries_[index]);

    do
    {
        Size child = index * 2 + 1;
        const Size right = child + 1;

        if (right < heapSize_ && Earlier(entries_[right], entries_[child]))
        {
            child = right;
        }

        if (!Earlier(entries_[child], entry))
        {
            break;
        }

        entries_[index] = std::move(entries_[child]);
        index = child;
    }
    while (index < firstLeaf);

    entries_[index] = std::move(entry);
}

void TimerScheduler::RemoveFromHeap(Size index) noexcept
{
    --heapSize_;

    if (index == heapSize_)
    {
        return;
    }

    entries_[index] = std::move(entries_[heapSize_]);

    // The last heap entry may belong above or below the removed slot.
    // Removing the root, the common dispatch path, only needs SiftDown.
    if (index != 0 && Earlier(entries_[index], entries_[(index - 1) / 2]))
    {
        SiftUp(index);
    }
    else
    {
        SiftDown(index);
    }
}

void TimerScheduler::EraseTailSlot(Size index) noexcept
{
    const Size last = entries_.Size() - 1;

    if (index != last)
    {
        entries_[index] = std::move(entries_[last]);
    }

    entries_.PopBack();
}

Result<TimerId> TimerScheduler::Schedule(
    u64 nowMs,
    u64 delayMs,
    bool repeat,
    TimerCallback callback,
    void* userData) noexcept
{
    if (callback == nullptr)
    {
        return Result<TimerId>(Failure{ Error(ErrorCode::InvalidArgument) });
    }

    if (nextId_ == 0 || delayMs > ~u64{0} - nowMs)
    {
        return Result<TimerId>(Failure{ Error(ErrorCode::Overflow) });
    }

    Entry entry;
    entry.id = nextId_;
    entry.dueMs = nowMs + delayMs;
    entry.delayMs = delayMs;
    entry.repeat = repeat;
    entry.callback = callback;
    entry.userData = userData;

    const Size appended = entries_.Size();

    // Commit the insertion only after the sole fallible operation.
    // No reference into entries_ survives a possible reallocation.
    if (Result<void> result = entries_.PushBack(entry); result.HasError())
    {
        return Result<TimerId>(Failure(result.Error()));
    }

    if (heapSize_ != appended)
    {
        // A callback scheduled a timer while repeats were deferred.
        // Move the first deferred entry to the newly allocated slot,
        // opening the heap boundary for the new timer.
        entries_[appended] = std::move(entries_[heapSize_]);
        entries_[heapSize_] = std::move(entry);
    }

    ++heapSize_;
    SiftUp(heapSize_ - 1);

    return Result<TimerId>(TimerId(nextId_++));
}

void TimerScheduler::Cancel(TimerId id) noexcept
{
    Size index = IndexOf(id);

    if (index == entries_.Size())
    {
        return;
    }

    if (index < heapSize_)
    {
        RemoveFromHeap(index);
        index = heapSize_;
    }

    EraseTailSlot(index);
}

bool TimerScheduler::Empty() const noexcept
{
    return entries_.Size() == 0;
}

Size TimerScheduler::Count() const noexcept
{
    return entries_.Size();
}

bool TimerScheduler::NextDueDelay(u64 nowMs, u64& outDelayMs) const noexcept
{
    const Size count = entries_.Size();

    if (count == 0)
    {
        return false;
    }

    // Slot zero is either the heap minimum or, when the heap is empty,
    // the first deferred repeat. The remaining heap entries cannot win.
    u64 earliest = entries_[0].dueMs;
    const Size firstDeferred = heapSize_ == 0 ? 1 : heapSize_;

    for (Size index = firstDeferred; index < count && earliest > nowMs; ++index)
    {
        if (entries_[index].dueMs < earliest)
        {
            earliest = entries_[index].dueMs;
        }
    }

    outDelayMs = earliest > nowMs ? earliest - nowMs : 0;
    return true;
}

Size TimerScheduler::PopDue(u64 nowMs) noexcept
{
    if (dispatching_ || heapSize_ == 0 || entries_[0].dueMs > nowMs)
    {
        return 0;
    }

    dispatching_ = true;
    Size firedCount = 0;

    do
    {
        // Keep callback arguments independent of vector storage. The
        // callback can grow the vector or cancel any remaining entry.
        Entry fired = std::move(entries_[0]);
        const TimerCallback callback = fired.callback;
        void* const userData = fired.userData;

        RemoveFromHeap(0);

        if (fired.repeat)
        {
            // Advance from the previous deadline to preserve cadence.
            // The vacant slot is immediately before the deferred suffix.
            // Keeping the repeat there makes its next deadline visible
            // to queries and its id available for cancellation, without
            // allowing another firing during this sweep.
            // Never wrap a future deadline into the past.
            fired.dueMs = fired.delayMs > ~u64{0} - fired.dueMs
                ? ~u64{0} : fired.dueMs + fired.delayMs;
            entries_[heapSize_] = std::move(fired);
        }
        else
        {
            // If repeats are deferred, move the final deferred entry
            // into the vacant boundary slot before shrinking the vector.
            EraseTailSlot(heapSize_);
        }

        callback(userData);
        ++firedCount;
    }
    while (heapSize_ != 0 && entries_[0].dueMs <= nowMs);

    // Restore only the surviving deferred repeats. SiftUp touches the
    // growing heap prefix exclusively, leaving the rest of the suffix
    // intact. No allocation or scan of unrelated future timers.
    while (heapSize_ < entries_.Size())
    {
        ++heapSize_;
        SiftUp(heapSize_ - 1);
    }

    dispatching_ = false;
    return firedCount;
}

} // namespace forge::core::platform
