#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "js/CallAndConstruct.h"
#include "js/String.h"
#include <string>
#include <utility>
#include "js/CompileOptions.h"
#include "js/CompilationAndEvaluation.h"
#include "js/Context.h"
#include "js/GCAPI.h"
#include "js/GlobalObject.h"
#include "js/Initialization.h"
#include "js/RealmOptions.h"
#include "js/RootingAPI.h"
#include "js/SourceText.h"
#include "js/Promise.h"
#include "js/Object.h"
#include "js/TracingAPI.h"
#include "js/Value.h"

#include "js/CallArgs.h"
#include "js/CharacterEncoding.h"
#include "js/PropertyAndElement.h"
#include "js/Conversions.h"
#include "js/Exception.h"
#include "js/ErrorReport.h"
#include "js/ArrayBuffer.h"
#include "js/experimental/TypedData.h"
#include "js/PropertyDescriptor.h"  // JSPROP_ENUMERATE (Phase 7.3, fs.statSync)

// Phase 7.9 (all confirmed by reading the headers in this tree):
//   js/ContextOptions.h      -- ContextOptions::setAsyncStack*()
//   js/GCVector.h            -- JS::StackGCVector, named by JSCSPEvalChecker
//   js/Principals.h          -- JSSecurityCallbacks / JSCSPEvalChecker
//   js/Stack.h               -- JS::BuildStackString (stack traces)
//   js/friend/ErrorMessages.h -- js::GetErrorMessage / JSMSG_NOT_FUNCTION
#include "js/ContextOptions.h"
#include "js/GCVector.h"
#include "js/Principals.h"
#include "js/Stack.h"
#include "js/friend/ErrorMessages.h"

// Phase 7.95: SpiderMonkey ESR 153 owns the microtask queue and exposes it
// through this header (RunJSMicroTask, EnqueueMicroTask, ...). The older
// 142 Nightly engine, where the embedder owned the queue, is no longer
// supported; see HISTORY.md, "Phase 7.95".
#include "js/friend/MicroTask.h"
#include "js/Modules.h"

// Phase 8: Forge.args (arrays), the interrupt callback that lets Ctrl+C stop
// a script stuck in a loop, and property specs for the Forge namespace.
#include "js/Array.h"
#include "js/Interrupt.h"
#include "js/PropertySpec.h"

// JS_NewPlainObject (Phase 7.3, fs's namespace object and statSync's
// returned {size} object) is not exposed under js/public -- confirmed by
// reading js/public/Object.h directly, which has no object-construction
// free function. It lives in jsapi.h instead (js/src/jsapi.h, confirmed by
// reading it directly), the classic top-level SpiderMonkey embedding
// header every other js/public/*.h include in this file was deliberately
// kept narrower than -- included here just for this one function.
#include "jsapi.h"

// Phase 8.2: js::GetPropertyKeys, for the op-table self-test (R2).
#include "jsfriendapi.h"

#include <atomic>

#include "forge-core/platform/Environment.h"
#include "forge-core/platform/IoLoop.h"
#include "forge-core/platform/Process.h"
#include "forge-core/platform/Stdio.h"
#include "forge-core/platform/Unicode.h"
#include "forge-core/LockGuard.h"
#include "forge-core/Mutex.h"
#include "forge-core/Assert.h"
#include "forge-core/File.h"
#include "forge-core/HashMap.h"
#include "forge-core/Path.h"
#include "forge-core/Result.h"
#include "forge-core/String.h"
#include "forge-core/StringView.h"
#include "forge-core/ThreadPool.h"
#include "forge-core/memory/DefaultAllocator.h"
#include "forge-core/memory/MakeUnique.h"
#include "forge-core/memory/UniquePtr.h"
#include "forge-core/memory/Vector.h"

// Phase 8: console and value formatting.
#include "runtime/Console.h"
#include "runtime/Inspect.h"

// Phase 8.2: Kavach, the permission checker.
#include "kavach/Kavach.h"
#include "kavach/Ops.h"

// Phase 8.3: shared binding helpers and the fs namespace, moved out of this
// file.
#include "runtime/Compartments.h"
#include "runtime/Fs.h"
#include "runtime/Modules.h"
#include "runtime/JsUtil.h"
#include "runtime/WebApis.h"  // Phase 10: DOMException, TextEncoder, ...

using forge::runtime::AsByteSpan;
using forge::runtime::CheckPathArg;
using forge::runtime::DefineStringOnPendingError;
using forge::runtime::ErrorCodeToString;
using forge::runtime::FromForgeString;
using forge::runtime::ThrowArgumentTypeError;
using forge::runtime::ThrowJsError;
using forge::runtime::ThrowKavachDenial;
using forge::runtime::ThrowRangeError;
using forge::runtime::ThrowTypeError;
using forge::runtime::ToForgeString;
using forge::runtime::Uint8ArrayFromBytes;

// cx points to SpiderMonkey's context object.
// Phase 10.1: two slots of Forge's own after the engine's. (This used to be
// JSCLASS_GLOBAL_FLAGS | JSCLASS_HAS_RESERVED_SLOTS(1), which ORs two slot
// counts: 6 | 1 happened to give the 7 slots needed, but 6 | 2 would give 6,
// leaving no room for either slot. See HISTORY.md, Phase 10.1.)
static const JSClass globalClass = {
    "global",
    JSCLASS_GLOBAL_FLAGS_WITH_SLOTS(2),
    &JS::DefaultGlobalClassOps,
};

enum GlobalSlots { RuntimeSlot = JSCLASS_GLOBAL_SLOT_COUNT, WebInternalsSlot };
static_assert(WebInternalsSlot == forge::runtime::kWebInternalsSlot,
              "runtime/WebApis.h and the global class agree on the slot");
static bool EnqueueMicrotask(JSContext* cx, JS::HandleObject callback);

// Forward declarations: ForgeTimerFired (defined further down, right after
// JsTimerRegistry) needs to reach the current Runtime's timer registry,
// but Runtime itself is only fully defined later in this file (it embeds
// JsTimerRegistry by value, so it can't be forward-declared-only at that
// point). Same pattern already used for EnqueueMicrotask above.
class JsTimerRegistry;
static JsTimerRegistry& GetRuntimeTimers(JSContext* cx);

//==============================================================================
// Process state (Phase 7.9)
//
// Forge follows Node's rules for fatal errors: an uncaught exception (in
// the main script, a timer callback or a microtask) or an unhandled
// Promise rejection prints the error with its stack trace and ends the
// process with exit code 1. Before Phase 7.9 a throwing microtask was never
// removed from the queue, unhandled rejections were silently ignored, and
// the process exited 0 in both cases.
//
// g_stopRequested makes the event loop stop as soon as a fatal error has
// been reported; nothing else runs after it.
//==============================================================================

static int g_exitCode = 0;
static bool g_stopRequested = false;

// Phase 8: Forge.exit() or a signal asked the process to end. The script is
// unwound with an uncatchable error, which must not be reported as one.
static bool g_exitRequested = false;

static void RequestExit(int exitCode) {
  g_exitCode = exitCode;
  g_exitRequested = true;
  g_stopRequested = true;
}

// Writes UTF-8 text to standard error through Forge's console-aware writer
// (Phase 8), so non-ASCII error messages show correctly on a console.
static void WriteStderr(forge::core::StringView text) {
  forge::core::platform::WriteStd(forge::core::platform::StdStream::Err, text.Data(),
                                  text.Size())
      .Ignore();
}

// Runtime code-generation policy, consulted by the engine's security
// callback (ForgeCodeGenerationAllowed below) for every eval(), new
// Function(...) and WebAssembly compilation. Both default to allowed;
// the CLI flags --disallow-code-generation-from-strings and
// --disallow-wasm turn them off. Kavach (Phase 9) will make this per
// package; for now the hook exists and is enforced process-wide.
struct CodeGenerationPolicy {
  bool allowStrings{true};
  bool allowWasm{true};
};

static CodeGenerationPolicy g_codeGenPolicy;

static bool ForgeCodeGenerationAllowed(
    JSContext* cx, JS::RuntimeCode kind, JS::Handle<JSString*> codeString,
    JS::CompilationType compilationType,
    JS::Handle<JS::StackGCVector<JSString*>> parameterStrings,
    JS::Handle<JSString*> bodyString,
    JS::Handle<JS::StackGCVector<JS::Value>> parameterArgs,
    JS::Handle<JS::Value> bodyArg, bool* outCanCompileStrings) {
  (void)cx;
  (void)codeString;
  (void)compilationType;
  (void)parameterStrings;
  (void)bodyString;
  (void)parameterArgs;
  (void)bodyArg;

  if (kind == JS::RuntimeCode::WASM) {
    *outCanCompileStrings = g_codeGenPolicy.allowWasm;
    return true;
  }

  // Phase 9.3: a dependency never turns a string into code. Its code comes
  // only from its own files, through the module loader. The engine's own
  // message would mention a "CSP", so Forge throws its own error.
  if (forge::runtime::IsDependencyRealm(cx)) {
    JS_ReportErrorASCII(cx,
                        "eval() and new Function() are turned off in packages: a package's "
                        "code is loaded only from its own files");
    forge::runtime::DefineStringOnPendingError(cx, "code",
                                               forge::core::StringView("PermissionDenied"));
    return false;
  }

  *outCanCompileStrings = g_codeGenPolicy.allowStrings;
  return true;
}

static const JSSecurityCallbacks kForgeSecurityCallbacks = {
    ForgeCodeGenerationAllowed,  // contentSecurityPolicyAllows
    nullptr,                     // codeForEvalGets (spec default)
    nullptr,                     // subsumes (single principal for now)
};

// Appends a saved-frame stack (the stack captured when an exception was
// thrown) to `out`, one indented frame per line. Appends nothing if there is
// no stack.
static void AppendStackFrames(JSContext* cx, JS::HandleObject stack, forge::core::String& out) {
  if (!stack) {
    return;
  }

  JS::RootedString str(cx);

  if (!JS::BuildStackString(cx, nullptr, stack, &str, 4) || !str) {
    JS_ClearPendingException(cx);
    return;
  }

  forge::core::String frames;

  if (!forge::runtime::AppendStringUtf8(cx, str, frames)) {
    JS_ClearPendingException(cx);
    return;
  }

  forge::core::StringView view = frames.View();

  while (!view.Empty() && view.Data()[view.Size() - 1] == '\n') {
    view = forge::core::StringView(view.Data(), view.Size() - 1);
  }

  if (!view.Empty()) {
    out.Append("\n").Ignore();
    out.Append(view).Ignore();
  }
}

// Prints an exception value plus its stack (Phase 7.9; Phase 8 formats it
// with runtime/Inspect.h and writes it through the console-aware writer).
//   file.js:3:9
//   Error: boom
//       inner@file.js:3:9
//       @file.js:5:1
// An Error prints its own stack; any other thrown value prints the stack
// captured when it was thrown. Formatting never runs script code.
static void PrintExceptionReport(JSContext* cx, const JS::ExceptionStack& exn,
                                 const char* context) {
  forge::core::String text;

  {
    JS::ErrorReportBuilder report(cx);

    if (report.init(cx, exn, JS::ErrorReportBuilder::NoSideEffects) && report.report() &&
        report.report()->filename) {
      const JSErrorReport* r = report.report();
      char position[48];
      snprintf(position, sizeof(position), ":%u:%u\n", r->lineno, r->column.oneOriginValue());
      text.Append(r->filename.c_str()).Ignore();
      text.Append(position).Ignore();
    }

    JS_ClearPendingException(cx);
  }

  JS::RootedValue value(cx, exn.exception());
  bool isError = false;

  if (value.isObject()) {
    JS::RootedObject obj(cx, &value.toObject());
    js::ESClass cls = js::ESClass::Other;
    isError = JS::GetBuiltinClass(cx, obj, &cls) && cls == js::ESClass::Error;
    JS_ClearPendingException(cx);
  }

  forge::runtime::InspectOptions options;
  options.rawTopLevelStrings = false;  // throw "x" prints 'x'

  if (!forge::runtime::AppendInspected(cx, value, text, options)) {
    JS_ClearPendingException(cx);
    text.Append("(the thrown value could not be formatted while handling ").Ignore();
    text.Append(context).Ignore();
    text.Append(")").Ignore();
  }

  if (!isError) {
    AppendStackFrames(cx, exn.stack(), text);
  }

  text.Append("\n").Ignore();
  WriteStderr(text.View());
}

// Prints (and consumes) whatever exception is currently pending on `cx`,
// including its stack trace (Phase 7.9), tagged with `context` for the
// fallback cases. Shared by every callback boundary that calls into JS and
// cannot propagate a C++ exception on failure (there are no C++ exceptions
// in this codebase — see forge-core's Result<T>/AGENTS.md philosophy; this
// is the JS-engine-boundary equivalent: report, don't throw, don't
// silently drop it).
static void ReportPendingException(JSContext* cx, const char* context) {
  if (!JS_IsExceptionPending(cx)) {
    if (g_exitRequested) {
      return;  // Forge.exit() or a signal: not an error
    }

    // JS::Call/Evaluate returned false with nothing pending: an
    // uncatchable error (for example, the engine terminated the script).
    fprintf(stderr, "Forge: %s terminated by an uncatchable error\n", context);
    return;
  }

  JS::ExceptionStack exn(cx);

  if (!JS::StealPendingExceptionStack(cx, &exn)) {
    JS_ClearPendingException(cx);
    fprintf(stderr, "Forge: %s failed (exception pending, but could not be retrieved)\n",
            context);
    return;
  }

  PrintExceptionReport(cx, exn, context);
}

// Reports the pending exception as uncaught and makes the process exit
// with code 1 once the event loop unwinds. Phase 10.2: first the HTML
// "report an exception" steps (runtime/WebApis.h): an "error" event at the
// program's global object, which a listener may cancel; then, if none
// did, HostReportUncaught below.
static void ReportFatalException(JSContext* cx, const char* context) {
  if (!JS_IsExceptionPending(cx)) {
    if (g_exitRequested) {
      // Forge.exit() or a signal unwound the script; the exit code is set.
      g_stopRequested = true;
      return;
    }

    fprintf(stderr, "Uncaught exception in %s:\n", context);
    ReportPendingException(cx, context);  // the "uncatchable error" line
    g_exitCode = 1;
    g_stopRequested = true;
    return;
  }

  JS::ExceptionStack exn(cx);

  if (!JS::StealPendingExceptionStack(cx, &exn)) {
    JS_ClearPendingException(cx);
    fprintf(stderr, "Uncaught exception in %s (it could not be retrieved)\n", context);
    g_exitCode = 1;
    g_stopRequested = true;
    return;
  }

  forge::runtime::ReportException(cx, exn, context);
}

// Phase 10.2 (runtime/WebApis.h): an exception nobody cancelled.
void forge::runtime::HostReportUncaught(JSContext* cx, const JS::ExceptionStack& exception,
                                        const char* context) {
  if (g_exitRequested) {
    g_stopRequested = true;  // Forge.exit() inside an error listener
    return;
  }

  fprintf(stderr, "Uncaught exception in %s:\n", context);
  PrintExceptionReport(cx, exception, context);
  g_exitCode = 1;
  g_stopRequested = true;
}

// Throws a TypeError "<what> is not a function" on cx.
static bool ThrowNotFunction(JSContext* cx, const char* what) {
  JS_ReportErrorNumberASCII(cx, js::GetErrorMessage, nullptr, JSMSG_NOT_FUNCTION, what);
  return false;
}

//==============================================================================
// Runtime Integration (Phase 6)
//
// The timer registry below is backed by forge-core's own containers
// (HashMap<K,V>) rather than std::unordered_map, and SetTimeout/SetInterval
// go through forge-core's MakeUnique<T> (Result<UniquePtr<T>>) rather than
// std::make_unique, so that an allocation failure is a reported JS OOM
// error instead of an abrupt std::terminate() (this codebase's
// -fno-exceptions build has no other way to recover from operator new
// failing). See HISTORY.md's Phase 6 entry for the bug this fixes:
// JsTimerRegistry::Add() schedules the native timer before it knows
// whether the JS-side wrapper can actually be stored. If storing it fails,
// the *already-armed* native timer must be cancelled before returning, or
// it fires against memory that's about to be freed. See the comment in
// Add() below.
//
// Until Phase 7.95 Forge also kept its own microtask queue here
// (Queue<UniquePtr<Microtask>>, traced from TraceForgeRoots). The engine
// owns that queue now; see ForgeJobQueue below.
//==============================================================================

// Job queue (Phase 7.95). The engine owns the microtask queue
// (js/friend/MicroTask.h); Forge decides when and how it is drained.
// Promise jobs are engine "JS microtasks" that must be run with
// JS::RunJSMicroTask inside the realm of JS::GetExecutionGlobalFromJSMicroTask.
// queueMicrotask() callbacks are enqueued by Forge as plain function values;
// the engine traces every queued value, so Forge keeps no queue or GC roots
// of its own. The drain policy is unchanged from Phase 7.9: jobs are popped
// before they run, JobQueueIsEmpty before the last one, ClearKeptObjects
// after the drain, and an exception is fatal (exit code 1).
// Mirrors InternalJobQueue::runJobs in ESR 153's js/src/vm/JSContext.cpp.

class ForgeJobQueue : public JS::JobQueue {
 public:
  bool getHostDefinedData(JSContext* cx, JS::MutableHandle<JSObject*> incumbentGlobal,
                          JS::MutableHandle<JSObject*> optionalHostDefinedData) const override {
    (void)cx;
    incumbentGlobal.set(nullptr);
    optionalHostDefinedData.set(nullptr);
    return true;
  }

  bool getHostDefinedGlobal(JSContext* cx, JS::MutableHandle<JSObject*> data) const override {
    (void)cx;
    data.set(nullptr);
    return true;
  }

  bool isDrainingStopped() const override { return false; }

  void runJobs(JSContext* cx) override {
    JS::Rooted<JS::GenericMicroTask> next(cx);

    while (!g_stopRequested && JS::HasAnyMicroTasks(cx)) {
      next = JS::DequeueNextMicroTask(cx);

      if (!JS::HasAnyMicroTasks(cx)) {
        JS::JobQueueIsEmpty(cx);
      }

      bool ok = true;

      if (JS::IsJSMicroTask(next)) {
        JS::Rooted<JS::JSMicroTask*> job(cx, JS::ToMaybeWrappedJSMicroTask(next));
        JS::RootedObject global(cx, JS::GetExecutionGlobalFromJSMicroTask(job));

        if (!global) {
          continue;  // dead wrapper: the engine skips these too
        }

        JSAutoRealm ar(cx, global);
        ok = JS::RunJSMicroTask(cx, job);
      } else if (next.isObject()) {
        // A queueMicrotask() callback.
        JS::RootedObject callback(cx, &next.toObject());
        JS::RootedValue rval(cx);
        // Phase 9.3: the callback may be a wrapper from another compartment.
        JS::RootedObject entry(cx, forge::runtime::RealmEntryFor(callback));
        JSAutoRealm ar(cx, entry);
        ok = JS::Call(cx, JS::UndefinedHandleValue, callback, JS::HandleValueArray::empty(),
                      &rval);
      }

      if (!ok) {
        ReportFatalException(cx, "microtask");
      }
    }

    JS::JobQueueMayNotBeEmpty(cx);
    JS::ClearKeptObjects(cx);
  }

 protected:
  js::UniquePtr<SavedJobQueue> saveJobQueue(JSContext* cx) override {
    (void)cx;
    return nullptr;  // only the Debugger API uses this; Forge has none yet
  }
};


//==============================================================================
// Timers
//
// Bridges the JS-facing setTimeout/setInterval/clearTimeout API onto
// forge::core::platform::IoLoop's TimerId-based scheduling (see
// ROADMAP.md Phase 2 / HISTORY.md — this replaces the old TimerQueue's
// manual "scan every timer, compare to now()" polling, driven by
// EventLoop's busy-wait, with the IOCP-backed loop actually sleeping until
// the next timer or I/O event).
//
// Two id spaces are kept deliberately separate: `jsId` is the small
// integer setTimeout()/setInterval() return to script (unchanged
// behaviour); `nativeId` is IoLoop's own forge::core::platform::TimerId,
// used only internally to cancel the right native timer.
//==============================================================================

static void ForgeTimerFired(void* userData) noexcept;
static void MicrotaskCheckpoint(JSContext* cx);

struct JsTimer {
  JSContext* cx;
  JS::Heap<JSObject*> callback;
  JS::PersistentRootedVector<JS::Value> arguments;
  // Phase 9.3: the realm that created the timer. The callback runs there,
  // and only that realm can cancel it (a package cannot clear the
  // program's timers by guessing their ids).
  JS::Realm* realm{nullptr};

  int jsId{0};
  forge::core::platform::TimerId nativeId{0};
  bool repeat{false};
  // Phase 10.3: a timer Forge scheduled for itself (AbortSignal.timeout,
  // HostScheduleInternalTimer; Phase 10.4: HostQueueTask). clearTimeout
  // cannot cancel it.
  bool internal{false};
  // Phase 10.3: it does not keep the program running (AbortSignal.timeout).
  bool unref{false};

  explicit JsTimer(JSContext* cx) : cx(cx), arguments(cx) {}
};

class JsTimerRegistry {
 public:
  explicit JsTimerRegistry(forge::core::platform::IoLoop& loop) : loop_(loop) {}

  // Takes ownership of `timer` (already populated with callback/arguments/
  // repeat/delayMs by the caller) and schedules it. Returns the JS-visible
  // id, or -1 if native scheduling (or JS-side registration) failed —
  // `timer` is destroyed in that case, nothing is left registered.
  int Add(forge::core::memory::UniquePtr<JsTimer> timer, uint64_t delayMs) {
    timer->jsId = nextJsId_++;

    JsTimer* raw = timer.Get();

    forge::core::Result<forge::core::platform::TimerId> scheduled =
        loop_.ScheduleTimer(delayMs, raw->repeat, &ForgeTimerFired, raw);

    if (scheduled.HasError()) {
      return -1;
    }

    raw->nativeId = scheduled.Value();

    int jsId = raw->jsId;

    forge::core::Result<bool> inserted = timers_.Insert(jsId, std::move(timer));

    if (inserted.HasError()) {
      // HashMap::Insert's failure path (its internal GrowIfNeeded() running
      // out of memory) returns before ever moving from its V&& argument —
      // so `timer` (this function's local parameter) still owns *raw at
      // this point. That means the native timer scheduled above is now
      // armed against memory that's about to be freed the moment this
      // function returns (timer's destructor runs, since nothing else took
      // ownership) — a real use-after-free the next time it fired. Cancel
      // it first so there's nothing left pointing at *raw once it's gone.
      loop_.CancelTimer(raw->nativeId);
      return -1;
    }

    if (raw->unref) {
      ++unrefCount_;
    }

    return jsId;
  }

  void CancelByJsId(int jsId, JS::Realm* realm) {
    forge::core::memory::UniquePtr<JsTimer>* found = timers_.Find(jsId);

    if (found == nullptr || (*found)->realm != realm || (*found)->internal) {
      return;
    }

    loop_.CancelTimer((*found)->nativeId);
    timers_.Erase(jsId);
  }

  // Called once a one-shot timer's callback has finished running, to
  // release its JsTimer. The native side has already removed the
  // corresponding entry itself (TimerScheduler::PopDue erases one-shots on
  // firing) — this only releases the JS-side wrapper.
  void RemoveFired(int jsId) {
    forge::core::memory::UniquePtr<JsTimer>* found = timers_.Find(jsId);

    if (found != nullptr && (*found)->unref) {
      --unrefCount_;
    }

    timers_.Erase(jsId);
  }

  // Phase 10.3: how many of the pending timers do not keep the event loop
  // running (Runtime::run()).
  forge::core::Size UnrefCount() const { return unrefCount_; }

  // Traces every live timer's JS callback so the GC does not collect it
  // out from under a still-pending timer. JS::Heap<T> (unlike
  // JS::PersistentRootedVector, which self-registers and needs no manual
  // tracing — that's why `arguments` above needed no attention here) is
  // *not* traced automatically; something owning it must do so explicitly.
  void TraceRoots(JSTracer* trc) {
    for (auto entry : timers_) {
      JS::TraceEdge(trc, &entry.Value()->callback, "forge-timer-callback");
    }
  }

  // Cancels and releases every still-pending timer. Must be called (via
  // Runtime::Shutdown()) while `cx` is still alive and before
  // JS_DestroyContext(cx) — each JsTimer holds a
  // JS::PersistentRootedVector<JS::Value>, which needs to unregister
  // itself from the still-live context when destroyed. Normally run()
  // only stops once every timer is already gone, but it can now also stop
  // early on a genuine I/O error (see Runtime::run()), which is exactly
  // the case this exists for.
  void Clear() {
    for (auto entry : timers_) {
      loop_.CancelTimer(entry.Value()->nativeId);
    }
    timers_.Clear();
    unrefCount_ = 0;
  }

 private:
  forge::core::platform::IoLoop& loop_;
  forge::core::HashMap<int, forge::core::memory::UniquePtr<JsTimer>> timers_;
  int nextJsId_{1};
  forge::core::Size unrefCount_{0};
};

static void ForgeTimerFired(void* userData) noexcept {
  auto* timer = static_cast<JsTimer*>(userData);
  JSContext* cx = timer->cx;
  bool repeat = timer->repeat;
  int jsId = timer->jsId;

  // Phase 7.9: after a fatal error nothing else may run, even if the
  // loop delivers more timers in the same RunOnce() batch.
  if (g_stopRequested) {
    return;
  }

  JS::RootedObject callback(cx, timer->callback);
  JS::RootedValue thisValue(cx, JS::UndefinedValue());
  JS::RootedValue rval(cx);
  JS::RootedObject global(cx, JS::GetRealmGlobalOrNull(timer->realm));

  if (global) {
    // Phase 9.3: in the realm that created the timer (a package's timer
    // callback is not the program's code).
    JSAutoRealm ar(cx, global);
    bool ok = JS::Call(cx, thisValue, callback, timer->arguments,
                       JS::MutableHandleValue(&rval));

    if (!ok) {
      ReportFatalException(cx, "timer callback");
    }
  }

  // On a one-shot timer this destroys *timer (via the registry's owning
  // HashMap), so nothing after it may touch `timer` — hence copying
  // jsId/repeat out at the top instead of reading timer->... below.
  if (!repeat) {
    GetRuntimeTimers(cx).RemoveFired(jsId);
  }

  // Phase 10.3.1: the HTML event loop runs a microtask checkpoint after
  // every task, so promise reactions queued by this callback run before
  // the next timer due in the same pass of the loop.
  MicrotaskCheckpoint(cx);
}

constexpr forge::core::Size kAsyncWorkerThreadCount = 4;

//==============================================================================
// Runtime / GC root tracing
//==============================================================================

static void TraceForgeRoots(JSTracer* trc, void* data);

//==============================================================================
// Signals and graceful shutdown (Phase 8)
//
// Windows delivers Ctrl+C and Ctrl+Break on a thread of its own. That thread
// never touches JavaScript; it only records the signal and wakes the main
// thread:
//   * If the script registered a listener (Forge.addSignalListener), the
//     event loop calls it on the main thread the next time it is idle. The
//     process keeps running unless the listener calls Forge.exit().
//   * With no listener, the script is stopped (an engine interrupt also
//     breaks out of a long-running loop) and the process exits with
//     128 + the signal number: 130 for SIGINT, 149 for SIGBREAK.
//   * A second signal that arrives before the first was handled ends the
//     process at once, so a stuck script can always be stopped.
// Closing the console window, logging off and shutting down keep the
// Windows default (the process is ended).
//==============================================================================

static constexpr int kSignalCount = 2;
static const char* const kSignalNames[kSignalCount] = {"SIGINT", "SIGBREAK"};
static const int kSignalExitCodes[kSignalCount] = {130, 149};

static std::atomic<int> g_pendingSignals[kSignalCount];
static std::atomic<bool> g_signalHasListener[kSignalCount];
static std::atomic<int> g_terminatingSignal{-1};

// The signal thread may use these only while holding g_signalMutex; the
// main thread clears them (under the mutex) before the context goes away.
static forge::core::Mutex g_signalMutex;
static JSContext* g_signalCx = nullptr;
static forge::core::platform::IoLoop* g_signalLoop = nullptr;

// Posted to the event loop to wake it; the work happens in Runtime::run().
static forge::core::platform::IoCompletion g_signalWake;

static void SignalWakeCompleted(forge::core::platform::IoCompletion*, DWORD, ULONG_PTR, bool,
                                DWORD) {}

static int SignalIndex(forge::core::platform::ConsoleSignal signal) {
  return signal == forge::core::platform::ConsoleSignal::Interrupt ? 0 : 1;
}

// Runs on the system's signal thread.
static bool OnConsoleSignal(forge::core::platform::ConsoleSignal signal) noexcept {
  const int index = SignalIndex(signal);
  forge::core::LockGuard<forge::core::Mutex> lock(g_signalMutex);

  if (g_signalCx == nullptr) {
    return false;  // no script running: default action
  }

  if (g_pendingSignals[index].fetch_add(1) > 0 || g_terminatingSignal.load() >= 0) {
    // The previous signal has not been handled: the script is stuck.
    forge::core::platform::TerminateProcessNow(static_cast<forge::core::u32>(kSignalExitCodes[index]));
  }

  if (!g_signalHasListener[index].load()) {
    int expected = -1;
    g_terminatingSignal.compare_exchange_strong(expected, index);
    JS_RequestInterruptCallback(g_signalCx);
  }

  if (g_signalLoop != nullptr) {
    g_signalLoop->PostCompletion(&g_signalWake, 0, 0).Ignore();
  }

  return true;
}

// JSInterruptCallback: runs on the main thread inside running script.
// Returning false stops the script with an uncatchable error.
static bool ForgeInterruptCallback(JSContext* cx) {
  (void)cx;
  const int index = g_terminatingSignal.load();

  if (index < 0) {
    return true;  // an interrupt the engine requested for itself
  }

  RequestExit(kSignalExitCodes[index]);
  return false;
}

class Runtime {
 public:
  explicit Runtime(JSContext* cx)
      : cx_(cx), loop_(), timers_(loop_), jobQueue_() {
    JS::SetJobQueue(cx, &jobQueue_);

    // Phase 7.9: track Promises rejected with no handler, so they can be
    // reported (and made fatal) once the microtask queue drains.
    JS::SetPromiseRejectionTrackerCallback(cx, &Runtime::TrackPromiseRejection, this);
  }

  // Must be called exactly once, after construction and before any timer
  // is scheduled or run() is called.
  [[nodiscard]] forge::core::Result<void> Initialize() {
    if (forge::core::Result<void> result = loop_.Initialize(); result.HasError()) {
      return result;
    }

    // Phase 7.5: a small fixed-size pool for async fs (and, later, any
    // other async I/O) dispatch. See kAsyncWorkerThreadCount's own
    // comment above for why this size is a starting point, not a tuned
    // value.
    if (forge::core::Result<void> poolResult =
            workerPool_.Initialize(kAsyncWorkerThreadCount);
        poolResult.HasError()) {
      return poolResult;
    }

    // Passes `this` (not `&timers_`, as before Phase 7.5) so
    // TraceForgeRoots below can reach every GC root this Runtime owns --
    // both the timer registry and, now, every in-flight async fs
    // operation's Promise -- through one Runtime::TraceRoots() method,
    // rather than threading a second pointer through separately.
    JS_AddExtraGCRootsTracer(cx_, TraceForgeRoots, this);
    return {};
  }

  // Drains microtasks, then blocks on the event loop for the next timer
  // or I/O completion, repeating until there is genuinely nothing left
  // pending — replaces the old EventLoop's busy-poll `while (...) { ...;
  // sleep_for(1ms); }` with the loop actually sleeping until something is
  // due (see ROADMAP.md Phase 2).
  //
  // pendingAsyncOps_ (Phase 7.5) is checked alongside the job queue and
  // the I/O loop's own idle state: IoLoop::Empty()'s own doc comment
  // already flags that it "does not yet account for pending async I/O
  // operations" -- without this, a script whose only remaining work is an
  // in-flight async fs read (no timer pending) would look identical to
  // "nothing left to do", and the process would exit before that read
  // ever completes. See FsAsync.md's Design Goals for the full reasoning.
  //
  // Phase 7.9: after every microtask drain, any Promise still rejected
  // without a handler is reported and ends the process with exit code 1
  // (Node's default since v15). The loop also stops at once after any
  // fatal error (g_stopRequested).
  // The HTML "perform a microtask checkpoint" steps: drain the microtask
  // queue, then notify about rejected promises (whose listeners may queue
  // more microtasks; drain again). Runs after every task: the main module,
  // each timer callback, each signal listener and each completed async
  // operation (before Phase 10.3.1 it ran only once per pass of the
  // loop, so two tasks due together shared one checkpoint). Not reentrant,
  // as in HTML: a checkpoint requested during one does nothing.
  void PerformMicrotaskCheckpoint() {
    if (performingCheckpoint_) {
      return;
    }

    performingCheckpoint_ = true;

    while (!g_stopRequested) {
      jobQueue_.runJobs(cx_);

      if (g_stopRequested) {
        break;
      }

      ReportUnhandledRejections();

      if (!JS::HasAnyMicroTasks(cx_)) {
        break;
      }
    }

    performingCheckpoint_ = false;
  }

  void run() {
    for (;;) {
      PerformMicrotaskCheckpoint();

      // Phase 8: Ctrl+C / Ctrl+Break recorded since the last pass.
      if (!g_stopRequested && DispatchSignals()) {
        continue;  // drain what the listeners queued before waiting
      }

      if (g_stopRequested) {
        break;
      }

      // Phase 10.3: internal timers (AbortSignal.timeout) do not count.
      // Every IoLoop timer is a JsTimer, so the loop's count includes them.
      if (!JS::HasAnyMicroTasks(cx_) && loop_.Count() <= timers_.UnrefCount() &&
          pendingAsyncOps_ == 0) {
        break;
      }

      forge::core::Result<void> result = loop_.RunOnce();

      if (result.HasError()) {
        fprintf(stderr, "Forge: event loop I/O error (native code %d)\n",
                result.Error().NativeCode());
        break;
      }
    }
  }

  JsTimerRegistry& timers() { return timers_; }

  // Called (via GetRuntime(cx)) by an async operation's dispatch site
  // (Phase 7.5.3 onward) at the moment work is handed to a ThreadPool
  // worker, so run() above doesn't treat the loop as idle while that
  // operation is still in flight. Every call must be paired with exactly
  // one later OnAsyncOperationFinished() call, once that operation's
  // completion has been delivered and its Promise settled.
  void OnAsyncOperationStarted() { ++pendingAsyncOps_; }

  // Mismatched Started()/Finished() calls are a real programmer error,
  // not a tolerated edge case, so this asserts rather than silently
  // wrapping/clamping if the count is already zero -- same "loud failure
  // over silent misbehavior" convention Thread.h's Joinable()/destructor
  // contract already uses elsewhere in this codebase.
  void OnAsyncOperationFinished() {
    FORGE_ASSERT(pendingAsyncOps_ > 0);
    --pendingAsyncOps_;
  }

  forge::core::platform::IoLoop& Loop() { return loop_; }

  // The single shared pool async fs dispatch (7.5.3 onward) submits its
  // worker-thread tasks to. Named generically (not "fs-specific") since
  // FsAsync.md's Extensibility section expects a future async net.* to
  // reuse the identical worker/main-thread split -- this pool is meant to
  // be shared across whatever async I/O features come after this one,
  // not fs-only.
  forge::core::ThreadPool& WorkerPool() { return workerPool_; }

  // Forge.addSignalListener / removeSignalListener (Phase 8). Adding the
  // same function twice has no effect, like addEventListener. Listeners do
  // not keep the event loop alive. Returns false only on out of memory.
  bool AddSignalListener(int signal, JSObject* callback) {
    for (forge::core::Size i = 0; i < signalListeners_.Size(); ++i) {
      if (signalListeners_[i]->signal == signal &&
          signalListeners_[i]->callback.unbarrieredGet() == callback) {
        return true;
      }
    }

    forge::core::Result<forge::core::memory::UniquePtr<SignalListener>> made =
        forge::core::memory::MakeUnique<SignalListener>();

    if (made.HasError()) {
      return false;
    }

    made.Value()->signal = signal;
    made.Value()->callback = callback;

    if (signalListeners_.PushBack(std::move(made.Value())).HasError()) {
      return false;
    }

    g_signalHasListener[signal].store(true);
    return true;
  }

  void RemoveSignalListener(int signal, JSObject* callback) {
    bool remaining = false;

    for (forge::core::Size i = 0; i < signalListeners_.Size();) {
      if (signalListeners_[i]->signal == signal &&
          signalListeners_[i]->callback.unbarrieredGet() == callback) {
        for (forge::core::Size j = i; j + 1 < signalListeners_.Size(); ++j) {
          signalListeners_[j] = std::move(signalListeners_[j + 1]);
        }

        signalListeners_.PopBack();
        continue;
      }

      remaining = remaining || signalListeners_[i]->signal == signal;
      ++i;
    }

    g_signalHasListener[signal].store(remaining);
  }

  // Traces every GC root this Runtime owns: the timer registry's
  // callbacks (unchanged from before Phase 7.5) plus every in-flight
  // async fs operation's Promise, from both pending-op maps -- so a GC
  // running while any fs.* async call is still in flight cannot collect
  // a Promise script no longer references (FsAsync.md's Design Goals).
  void TraceRoots(JSTracer* trc) {
    timers_.TraceRoots(trc);

    for (forge::core::Size i = 0; i < unhandledRejections_.Size(); ++i) {
      JS::TraceEdge(trc, &unhandledRejections_[i]->promise, "forge-unhandled-rejection");
    }

    for (forge::core::Size i = 0; i < reportingRejections_.Size(); ++i) {
      JS::TraceEdge(trc, &reportingRejections_[i]->promise, "forge-reporting-rejection");
    }

    for (forge::core::Size i = 0; i < handledLater_.Size(); ++i) {
      JS::TraceEdge(trc, &handledLater_[i]->promise, "forge-rejection-handled-later");
    }

    for (forge::core::Size i = 0; i < signalListeners_.Size(); ++i) {
      JS::TraceEdge(trc, &signalListeners_[i]->callback, "forge-signal-listener");
    }
  }

  // Releases every still-pending timer, and stops the worker pool.
  // Call this once, after run() has returned (however it returned), and
  // before JS_DestroyContext(cx) -- see JsTimerRegistry::Clear() for
  // exactly why this ordering matters.
  //
  // workerPool_.Shutdown() blocks until every already-running worker
  // task finishes (joins every thread) -- see ThreadPool::Shutdown's own
  // contract. That matters here specifically: it guarantees no worker
  // thread is still writing to any pending op by the time the two
  // Clear() calls below run, so clearing them here (while cx is still
  // alive) is safe -- releasing each entry's JS::Heap<promise> in a
  // context where JS::Heap's own barrier machinery still has a live cx
  // to work with, rather than deferring that release to Runtime's own
  // implicit destructor, which runs later in main() -- after
  // JS_DestroyContext(cx) -- where doing the same thing would not be.
  //
  // Known, accepted gap this does NOT solve: if run() exited early (e.g.
  // a genuine I/O error) while an async fs operation was still in flight,
  // that operation's Promise is simply dropped here, unresolved and
  // unrejected, rather than ever being settled -- there is no script left
  // running to observe it either way once run() has already exited, so
  // this is a silent-but-harmless loss of that operation's result, not a
  // crash or UB. Not addressed further by this milestone.
  //
  // Phase 7.9: also releases tracked rejections while cx is alive.
  // Microtasks still queued after a fatal error belong to the engine
  // (Phase 7.95) and are dropped with the context.
  void Shutdown() {
    workerPool_.Shutdown();
    forge::runtime::ShutdownDerivations();
    forge::runtime::ShutdownFs(cx_);  // Phase 8.3: pending fs jobs, while cx is alive
    timers_.Clear();
    unhandledRejections_.Clear();
    reportingRejections_.Clear();
    handledLater_.Clear();
    signalListeners_.Clear();

    for (int i = 0; i < kSignalCount; ++i) {
      g_signalHasListener[i].store(false);
    }
  }

 private:
  JSContext* cx_;
  forge::core::platform::IoLoop loop_;
  JsTimerRegistry timers_;
  ForgeJobQueue jobQueue_;
  forge::core::ThreadPool workerPool_;

  // Phase 7.5: count of in-flight async fs (and, later, any other async
  // I/O) operations dispatched onto ThreadPool but not yet completed.
  // Kept here, on Runtime, rather than on IoLoop -- IoLoop::Empty()'s own
  // doc comment explicitly defers this bookkeeping to the caller instead
  // of mandating it live inside IoLoop, and IoLoop's public API stays
  // frozen per FsAsync.md's Dependencies section (nothing here touches
  // IocpLoop.h/.cpp).
  forge::core::Size pendingAsyncOps_{ 0 };
  bool performingCheckpoint_{false};

  // Phase 7.9: Promises currently rejected with no handler, oldest first.
  struct TrackedRejection {
    JS::Heap<JSObject*> promise;
  };

  forge::core::Vector<forge::core::memory::UniquePtr<TrackedRejection>> unhandledRejections_;

  // Phase 10.2: the rejections whose "unhandledrejection" events are being
  // dispatched right now, and rejections that got a handler after being
  // reported (each may fire "rejectionhandled"). Both are traced.
  forge::core::Vector<forge::core::memory::UniquePtr<TrackedRejection>> reportingRejections_;
  forge::core::Vector<forge::core::memory::UniquePtr<TrackedRejection>> handledLater_;

  // Phase 8: Forge.addSignalListener callbacks, in registration order.
  struct SignalListener {
    int signal{0};
    JS::Heap<JSObject*> callback;
  };

  forge::core::Vector<forge::core::memory::UniquePtr<SignalListener>> signalListeners_;

  // Handles signals recorded by OnConsoleSignal (Phase 8). Returns true if
  // any listener ran, so run() drains the microtasks it may have queued.
  bool DispatchSignals() {
    bool ranListener = false;

    for (int index = 0; index < kSignalCount && !g_stopRequested; ++index) {
      if (g_pendingSignals[index].load() == 0) {
        continue;
      }

      const int terminating = g_terminatingSignal.load();

      if (terminating >= 0 || !g_signalHasListener[index].load()) {
        RequestExit(kSignalExitCodes[terminating >= 0 ? terminating : index]);
        return ranListener;
      }

      // Copy the listeners first: one may add or remove listeners.
      JS::RootedVector<JSObject*> callbacks(cx_);

      for (forge::core::Size i = 0; i < signalListeners_.Size(); ++i) {
        if (signalListeners_[i]->signal == index &&
            !callbacks.append(signalListeners_[i]->callback.get())) {
          fprintf(stderr, "Forge: out of memory while handling %s\n", kSignalNames[index]);
          RequestExit(kSignalExitCodes[index]);
          return ranListener;
        }
      }

      // Cleared only now: a second signal arriving while the listeners
      // were being collected counts as "not handled yet".
      g_pendingSignals[index].store(0);

      for (size_t i = 0; i < callbacks.length() && !g_stopRequested; ++i) {
        JS::RootedObject callback(cx_, callbacks[i]);
        JS::RootedObject entry(cx_, forge::runtime::RealmEntryFor(callback));
        JSAutoRealm ar(cx_, entry);
        JS::RootedValue name(cx_);
        JSString* nameStr = JS_NewStringCopyZ(cx_, kSignalNames[index]);
        bool ok = nameStr != nullptr;

        if (ok) {
          name.setString(nameStr);
          JS::RootedValue fn(cx_, JS::ObjectValue(*callback));
          JS::RootedValue rval(cx_);
          ok = JS::Call(cx_, JS::UndefinedHandleValue, fn, JS::HandleValueArray(name), &rval);
        }

        if (!ok) {
          ReportFatalException(cx_, "signal listener");
        }

        ranListener = true;
        // Each listener call is a task: a checkpoint before the next one.
        PerformMicrotaskCheckpoint();
      }
    }

    return ranListener;
  }

  // JS::PromiseRejectionTrackerCallback. Called synchronously by the
  // engine when a Promise is rejected with no handler (Unhandled), and when
  // a handler is attached later (Handled).
  static void TrackPromiseRejection(JSContext* cx, bool mutedErrors, JS::HandleObject promise,
                                    JS::PromiseRejectionHandlingState state, void* data) {
    (void)mutedErrors;
    auto* self = static_cast<Runtime*>(data);
    auto& list = self->unhandledRejections_;

    if (state == JS::PromiseRejectionHandlingState::Handled) {
      for (forge::core::Size i = 0; i < list.Size(); ++i) {
        if (list[i]->promise.unbarrieredGet() == promise.get()) {
          for (forge::core::Size j = i; j + 1 < list.Size(); ++j) {
            list[j] = std::move(list[j + 1]);
          }

          list.PopBack();
          return;
        }
      }

      // Phase 10.2: already reported. If its event was cancelled, the next
      // pass fires "rejectionhandled" (runtime/WebApis.h).
    }

    auto& target = state == JS::PromiseRejectionHandlingState::Handled ? self->handledLater_ : list;
    forge::core::Result<forge::core::memory::UniquePtr<TrackedRejection>> made =
        forge::core::memory::MakeUnique<TrackedRejection>();

    if (made.HasValue()) {
      made.Value()->promise = promise;

      if (target.PushBack(std::move(made.Value())).HasValue()) {
        return;
      }
    }

    // Out of memory while tracking: fail closed rather than silently lose
    // an unhandled rejection.
    (void)cx;
    fprintf(stderr, "Forge: out of memory while tracking an unhandled Promise rejection\n");
    g_exitCode = 1;
    g_stopRequested = true;
  }

  // The HTML "notify about rejected promises" steps, after a microtask
  // drain. Phase 10.2: first "rejectionhandled" for reported rejections
  // that got a handler since; then, for each rejection still without a
  // handler, an "unhandledrejection" event at the program's global object.
  // A rejection whose event no listener cancelled is printed (with the
  // reason's own stack when it is an Error) and makes the process exit
  // with code 1.
  void ReportUnhandledRejections() {
    for (forge::core::Size i = 0; i < handledLater_.Size(); ++i) {
      JS::RootedObject promise(cx_, handledLater_[i]->promise);
      JSAutoRealm ar(cx_, promise);
      forge::runtime::FireRejectionHandled(cx_, promise);
    }

    handledLater_.Clear();

    if (unhandledRejections_.Empty()) {
      return;
    }

    // Listeners may reject or handle promises meanwhile: new rejections go
    // to the (now empty) unhandledRejections_ for the next pass.
    reportingRejections_ = std::move(unhandledRejections_);
    unhandledRejections_.Clear();
    bool fatal = false;

    for (forge::core::Size i = 0; i < reportingRejections_.Size() && !g_exitRequested; ++i) {
      JS::RootedObject promise(cx_, reportingRejections_[i]->promise);
      JSAutoRealm ar(cx_, promise);

      if (JS::GetPromiseIsHandled(promise)) {
        continue;  // an earlier listener attached a handler
      }

      bool handled = false;
      forge::runtime::FireUnhandledRejection(cx_, promise, &handled);

      if (handled) {
        continue;
      }

      JS::RootedValue reason(cx_, JS::GetPromiseResult(promise));
      JS::RootedObject stack(cx_);

      if (reason.isObject()) {
        JS::RootedObject reasonObj(cx_, &reason.toObject());
        stack = JS::ExceptionStackOrNull(reasonObj);
      }

      fprintf(stderr, "Uncaught (in promise):\n");
      JS::ExceptionStack exn(cx_, reason, stack);
      PrintExceptionReport(cx_, exn, "unhandled promise rejection");
      fatal = true;
    }

    reportingRejections_.Clear();

    if (fatal && !g_exitRequested) {
      g_exitCode = 1;
      g_stopRequested = true;
    }
  }
};

static void TraceForgeRoots(JSTracer* trc, void* data) {
  auto* runtime = static_cast<Runtime*>(data);

  runtime->TraceRoots(trc);
}

Runtime* GetRuntime(JSContext* cx)
{
    JS::RootedObject global(
        cx,
        JS::CurrentGlobalOrNull(cx)
    );

    if (!global) {
        return nullptr;
    }

    JS::Value value =
        JS::GetReservedSlot(global, RuntimeSlot);

    return static_cast<Runtime*>(value.toPrivate());
}

// Thin helper so ForgeTimerFired (a free function, declared above Runtime)
// can reach the registry without needing Runtime's full definition visible
// at its point of use.
static JsTimerRegistry& GetRuntimeTimers(JSContext* cx) {
  return GetRuntime(cx)->timers();
}

static void MicrotaskCheckpoint(JSContext* cx) {
  Runtime* runtime = GetRuntime(cx);

  if (runtime != nullptr) {
    runtime->PerformMicrotaskCheckpoint();
  }
}

// Phase 8.3: what runtime/Fs.cpp needs from the event loop owner.
namespace forge::runtime {

forge::core::ThreadPool& HostWorkerPool(JSContext* cx) { return GetRuntime(cx)->WorkerPool(); }

forge::core::platform::IoLoop& HostIoLoop(JSContext* cx) { return GetRuntime(cx)->Loop(); }

void HostAsyncStarted(JSContext* cx) { GetRuntime(cx)->OnAsyncOperationStarted(); }

void HostAsyncFinished(JSContext* cx) { GetRuntime(cx)->OnAsyncOperationFinished(); }

void HostMicrotaskCheckpoint(JSContext* cx) { MicrotaskCheckpoint(cx); }
// Phase 9.1 (runtime/Modules.h).
bool HostExitRequested(JSContext* cx) {
  (void)cx;
  return g_exitRequested;
}
void HostReportFatal(JSContext* cx, const char* context) { ReportFatalException(cx, context); }

}  // namespace forge::runtime

// print(...values): the engine shell's print, kept for older scripts.
// Each value goes through ToString (it may run the value's toString) and
// the line is written through the console-aware writer (Phase 8), so
// non-ASCII text shows correctly. New code should use console.log.
static bool Print(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  forge::core::String line;

  for (unsigned i = 0; i < args.length(); i++) {
    JS::RootedString str(cx, JS::ToString(cx, args[i]));

    if (!str || !forge::runtime::AppendStringUtf8(cx, str, line)) {
      return false;
    }

    if (i + 1 < args.length() && line.Append(' ').HasError()) {
      JS_ReportOutOfMemory(cx);
      return false;
    }
  }

  if (line.Append('\n').HasError()) {
    JS_ReportOutOfMemory(cx);
    return false;
  }

  forge::core::platform::WriteStd(forge::core::platform::StdStream::Out, line.Data(), line.Size())
      .Ignore();
  args.rval().setUndefined();
  return true;
}

// Shared by setTimeout and setInterval (Phase 7.9). Before, both
// returned false WITHOUT setting an exception when called with fewer than
// two arguments or a non-object callback. Returning false with nothing
// pending is SpiderMonkey's "uncatchable termination" signal, so
// `setTimeout(fn)` silently killed the whole script. Now:
//   * the delay is optional and defaults to 0, as in browsers and Node;
//   * a non-callable callback throws a catchable TypeError (Forge never
//     evaluates a string callback);
//   * a delay that is negative or NaN becomes 0, and one above
//     2147483647 ms becomes 1, as in Node. Casting a huge double straight
//     to uint64_t was undefined behaviour.
static bool ScheduleJsTimer(JSContext* cx, unsigned argc, JS::Value* vp, bool repeat) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  const char* name = repeat ? "setInterval" : "setTimeout";

  if (!args.get(0).isObject() || !JS::IsCallable(&args[0].toObject())) {
    return ThrowNotFunction(cx, repeat ? "setInterval callback" : "setTimeout callback");
  }

  double delay = 0;

  if (args.length() >= 2 && !JS::ToNumber(cx, args[1], &delay)) {
    return false;
  }

  if (!(delay >= 0)) {  // also catches NaN
    delay = 0;
  } else if (delay > 2147483647.0) {
    delay = 1;
  }

  forge::core::Result<forge::core::memory::UniquePtr<JsTimer>> made =
      forge::core::memory::MakeUnique<JsTimer>(cx);

  if (made.HasError()) {
    JS_ReportOutOfMemory(cx);
    return false;
  }

  forge::core::memory::UniquePtr<JsTimer> timer = std::move(made.Value());

  JS::RootedObject callback(cx, &args[0].toObject());
  timer->callback = callback;
  timer->repeat = repeat;
  timer->realm = JS::GetCurrentRealmOrNull(cx);

  for (unsigned i = 2; i < args.length(); i++) {
    if (!timer->arguments.append(args[i])) {
      JS_ReportOutOfMemory(cx);
      return false;
    }
  }

  int id = GetRuntime(cx)->timers().Add(std::move(timer), static_cast<uint64_t>(delay));

  if (id < 0) {
    JS_ReportErrorASCII(cx, "%s: failed to schedule timer", name);
    return false;
  }

  args.rval().setInt32(id);

  return true;
}

static bool SetTimeout(JSContext* cx, unsigned argc, JS::Value* vp) {
  return ScheduleJsTimer(cx, argc, vp, /*repeat=*/false);
}

// Phase 10.3 (runtime/WebApis.h): AbortSignal.timeout's timer.
bool forge::runtime::HostScheduleInternalTimer(JSContext* cx, JS::HandleObject callback,
                                               double delayMs) {
  Runtime* runtime = GetRuntime(cx);

  if (runtime == nullptr) {
    JS_ReportErrorASCII(cx, "AbortSignal.timeout: no event loop in this realm");
    return false;
  }

  forge::core::Result<forge::core::memory::UniquePtr<JsTimer>> made =
      forge::core::memory::MakeUnique<JsTimer>(cx);

  if (made.HasError()) {
    JS_ReportOutOfMemory(cx);
    return false;
  }

  forge::core::memory::UniquePtr<JsTimer> timer = std::move(made.Value());
  timer->callback = callback;
  timer->repeat = false;
  timer->internal = true;
  timer->unref = true;
  timer->realm = JS::GetCurrentRealmOrNull(cx);

  // The script passes an integer from 0 to 2^53 - 1; anything else is
  // clamped. IocpLoop waits in steps of at most 2^32 - 2 ms.
  const double kMaxDelay = 9007199254740991.0;
  const uint64_t delay = !(delayMs > 0) ? 0
                         : delayMs >= kMaxDelay ? static_cast<uint64_t>(kMaxDelay)
                                                : static_cast<uint64_t>(delayMs);

  if (runtime->timers().Add(std::move(timer), delay) < 0) {
    JS_ReportErrorASCII(cx, "AbortSignal.timeout: failed to schedule the timer");
    return false;
  }

  return true;
}

// Phase 10.4 (runtime/WebApis.h): a task for MessagePort deliveries, a
// timer due now that clearTimeout cannot cancel and that keeps the program
// running. Timers due together fire in the order they were made, so tasks
// keep their order among themselves and with setTimeout(f, 0).
bool forge::runtime::HostQueueTask(JSContext* cx, JS::HandleObject callback) {
  Runtime* runtime = GetRuntime(cx);

  if (runtime == nullptr) {
    JS_ReportErrorASCII(cx, "Forge: no event loop in this realm");
    return false;
  }

  forge::core::Result<forge::core::memory::UniquePtr<JsTimer>> made =
      forge::core::memory::MakeUnique<JsTimer>(cx);

  if (made.HasError()) {
    JS_ReportOutOfMemory(cx);
    return false;
  }

  forge::core::memory::UniquePtr<JsTimer> timer = std::move(made.Value());
  timer->callback = callback;
  timer->repeat = false;
  timer->internal = true;
  timer->realm = JS::GetCurrentRealmOrNull(cx);

  if (runtime->timers().Add(std::move(timer), 0) < 0) {
    JS_ReportErrorASCII(cx, "Forge: failed to queue a task");
    return false;
  }

  return true;
}
static bool ClearTimeout(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

  // Phase 7.9: clearTimeout() with no argument is a no-op (browsers and
  // Node); it used to return false with no exception, which terminated
  // the script.
  if (argc < 1) {
    args.rval().setUndefined();
    return true;
  }

  int32_t id;

  if (!JS::ToInt32(cx, args[0], &id)) {
    return false;
  }

  GetRuntime(cx)->timers().CancelByJsId(id, JS::GetCurrentRealmOrNull(cx));

  args.rval().setUndefined();

  return true;
}
static bool SetInterval(JSContext* cx, unsigned argc, JS::Value* vp) {
  return ScheduleJsTimer(cx, argc, vp, /*repeat=*/true);
}
static bool EnqueueMicrotask(JSContext* cx, JS::HandleObject callback) {
  // Phase 7.95: the engine queue holds (and traces) the callback itself.
  if (!JS::EnqueueMicroTask(cx, JS::ObjectValue(*callback))) {
    if (!JS_IsExceptionPending(cx)) {
      JS_ReportOutOfMemory(cx);
    }
    return false;
  }

  // Undo any JS::JobQueueIsEmpty() from runJobs: the queue is not empty
  // any more (same as the engine's InternalJobQueue).
  JS::JobQueueMayNotBeEmpty(cx);
  return true;
}
static bool QueueMicrotask(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

  // Phase 7.9: a missing or non-callable argument is a catchable
  // TypeError, not a silent termination.
  if (!args.get(0).isObject() || !JS::IsCallable(&args[0].toObject())) {
    return ThrowNotFunction(cx, "queueMicrotask callback");
  }

  JS::RootedObject callback(cx, &args[0].toObject());

  if (!EnqueueMicrotask(cx, callback)) {
    return false;
  }

  args.rval().setUndefined();

  return true;
}

//==============================================================================
// JS/Native Marshalling Primitives (Phase 7.2) -- real-build-confirmed
// 2026-07-30 (`python mach build` succeeded against this exact file).
//
// Implements JsBindings.md's frozen "Public API" section verbatim (same
// names, parameter types, return types) -- the conventions every future
// JS-visible binding (fs now; net/threads later) is meant to share rather
// than each reinventing its own error/marshalling glue. See JsBindings.md
// for the full design rationale; only implementation-specific notes are
// repeated here.
//
// All six are `static` (internal linkage), matching every other helper
// in this file (Print/SetTimeout/ReportPendingException/etc.) -- none of
// them need to be visible outside this translation unit. None of the six
// are called from any JS-visible entry point yet -- Phase 7.3 (the
// concrete `fs.*Sync` bindings from Fs.md) is what wires them up to a
// JS_DefineFunction. Until then, the self-test suite below (run via
// `forge --self-test`) is what exercises them for real: it gives every
// one of these six a genuine call site with a live JSContext/Realm, so
// none needs an [[maybe_unused]] marker despite nothing script-visible
// calling them yet.
//
// Verification history (per AGENTS.md's "Be Honest"): every SpiderMonkey
// function name/signature used below (JS_NewStringCopyUTF8N,
// JS_IsUint8Array, JS_NewUint8Array, JS_GetUint8ArrayData,
// JS_GetTypedArrayByteLength, JS::IsArrayBufferObject,
// JS::IsDetachedArrayBufferObject, JS::GetArrayBufferData,
// JS::GetArrayBufferByteLength, JS::AutoCheckCannotGC, and everything
// already proven by Print()/SetTimeout()/etc. above) was confirmed by
// reading the real headers under this tree's own
// js/public/{ArrayBuffer.h,experimental/TypedData.h,String.h,
// Exception.h,ErrorReport.h,Conversions.h,PropertyAndElement.h,
// Value.h,GCAPI.h,RootingAPI.h} directly before writing this code -- not
// guessed or inferred from memory. Before the real `mach build`, the
// forge-core-facing logic was separately compiled and run (real
// forge-core headers + a signature-faithful fake JSAPI shim) under
// g++/clang++ with full warnings, ASan+UBSan, and valgrind (16/16
// scenarios, 0 leaks) -- see HISTORY.md's Phase 7.2 entry for the full
// account. The real `mach build` succeeding confirms the SpiderMonkey
// call shapes themselves were right; the self-test suite below adds the
// one thing neither of those passes covered: actually calling these
// functions against a live JSContext and checking their results.
//==============================================================================

// Phase 7.2 smoke tests -- run via `forge --self-test` (see main()'s CLI
// dispatch below). Exercises each of the six marshalling helpers above
// against a real, live JSContext/Realm -- the one verification step the
// sandbox this was implemented in genuinely could not do (no real
// js/public build graph available there; see the block comment above and
// HISTORY.md's Phase 7.2 entry for what *was* done there). Not
// JS-visible, not part of Fs.md's surface -- a self-contained internal
// diagnostic for this phase, expected to be complemented (not replaced)
// by real fs.*Sync-driven coverage once Phase 7.3 wires these up.
//==============================================================================

// Evaluates a small JS expression and returns its value. Reuses the exact
// JS::SourceText<mozilla::Utf8Unit>/JS::CompileOptions/JS::Evaluate shape
// main() already uses for real script files below, just against an
// in-memory literal instead of a file -- lets the self-tests construct
// arbitrary JS values (a Symbol, a Uint8Array, an ArrayBuffer, ...) for
// the marshalling helpers to operate on. An expression that throws (e.g.
// `Symbol('x')` fed to something expecting ToString to succeed) leaves
// that exception pending for the caller to handle -- not swallowed here.
static bool EvaluateExpression(JSContext* cx, const char* expr,
                               JS::MutableHandleValue rval) {
  JS::SourceText<mozilla::Utf8Unit> src;

  if (!src.init(cx, expr, strlen(expr), JS::SourceOwnership::Borrowed)) {
    return false;
  }

  JS::CompileOptions opts(cx);
  opts.setFileAndLine("<self-test>", 1);

  return JS::Evaluate(cx, opts, src, rval);
}

static bool SelfTest_ToForgeStringFromLiteral(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "'hello world'", &val)) {
    fprintf(stderr, "  FAIL ToForgeString(literal): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::String> result = ToForgeString(cx, val);

  if (result.HasError()) {
    fprintf(stderr, "  FAIL ToForgeString(literal): unexpected error\n");
    return false;
  }
  if (result.Value().View() != forge::core::StringView("hello world")) {
    fprintf(stderr, "  FAIL ToForgeString(literal): content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_ToForgeStringFromNumber(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "42", &val)) {
    fprintf(stderr, "  FAIL ToForgeString(number): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::String> result = ToForgeString(cx, val);

  if (result.HasError() || result.Value().View() != forge::core::StringView("42")) {
    fprintf(stderr, "  FAIL ToForgeString(number): expected \"42\"\n");
    return false;
  }

  return true;
}

// JS::ToString (the abstract ToString operation) throws a TypeError for a
// Symbol -- this exercises ToForgeString's failure path and the
// JS_ClearPendingException contract documented in JsBindings.md: after a
// failed Result<T>, no exception should be left pending on `cx`.
static bool SelfTest_ToForgeStringSymbolFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "Symbol('x')", &val)) {
    fprintf(stderr, "  FAIL ToForgeString(symbol): evaluate itself failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::String> result = ToForgeString(cx, val);
  bool ok = true;

  if (!result.HasError()) {
    fprintf(stderr,
            "  FAIL ToForgeString(symbol): expected failure (ToString "
            "throws on a Symbol)\n");
    ok = false;
  } else if (result.Error().Code() != forge::core::ErrorCode::InvalidArgument) {
    fprintf(stderr, "  FAIL ToForgeString(symbol): expected InvalidArgument\n");
    ok = false;
  }

  if (JS_IsExceptionPending(cx)) {
    fprintf(stderr,
            "  FAIL ToForgeString(symbol): exception left pending -- "
            "violates the documented JS_ClearPendingException contract\n");
    JS_ClearPendingException(cx);
    ok = false;
  }

  return ok;
}

static bool SelfTest_FromForgeStringRoundTrip(JSContext* cx) {
  const forge::core::StringView text("round-trip");
  JSString* str = FromForgeString(cx, text);

  if (!str) {
    fprintf(stderr, "  FAIL FromForgeString: unexpected null\n");
    return false;
  }

  bool match = false;
  if (!JS_StringEqualsAscii(cx, str, "round-trip", &match) || !match) {
    fprintf(stderr, "  FAIL FromForgeString: content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_Uint8ArrayFromBytes(JSContext* cx) {
  forge::core::Vector<forge::core::u8> bytes;

  const bool pushOk = !bytes.PushBack(forge::core::u8{10}).HasError() &&
                      !bytes.PushBack(forge::core::u8{20}).HasError() &&
                      !bytes.PushBack(forge::core::u8{30}).HasError();

  if (!pushOk) {
    fprintf(stderr, "  FAIL Uint8ArrayFromBytes: test setup PushBack failed\n");
    return false;
  }

  JS::RootedObject array(cx, Uint8ArrayFromBytes(cx, std::move(bytes)));

  if (!array) {
    fprintf(stderr, "  FAIL Uint8ArrayFromBytes: returned null\n");
    return false;
  }
  if (!JS_IsUint8Array(array)) {
    fprintf(stderr, "  FAIL Uint8ArrayFromBytes: result is not a Uint8Array\n");
    return false;
  }

  JS::AutoCheckCannotGC nogc(cx);
  bool isSharedMemory = false;
  uint8_t* data = JS_GetUint8ArrayData(array, &isSharedMemory, nogc);
  const size_t length = JS_GetTypedArrayByteLength(array);

  if (length != 3 || data[0] != 10 || data[1] != 20 || data[2] != 30) {
    fprintf(stderr, "  FAIL Uint8ArrayFromBytes: content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_AsByteSpanUint8Array(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "new Uint8Array([10, 20, 30])", &val)) {
    fprintf(stderr, "  FAIL AsByteSpan(Uint8Array): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::Span<const forge::core::u8>> result =
      AsByteSpan(cx, val);

  if (result.HasError()) {
    fprintf(stderr, "  FAIL AsByteSpan(Uint8Array): unexpected error\n");
    return false;
  }

  const forge::core::Span<const forge::core::u8> span = result.Value();
  if (span.Size() != 3 || span[0] != 10 || span[1] != 20 || span[2] != 30) {
    fprintf(stderr, "  FAIL AsByteSpan(Uint8Array): content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_AsByteSpanArrayBuffer(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "new ArrayBuffer(4)", &val)) {
    fprintf(stderr, "  FAIL AsByteSpan(ArrayBuffer): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::Span<const forge::core::u8>> result =
      AsByteSpan(cx, val);

  if (result.HasError() || result.Value().Size() != 4) {
    fprintf(stderr, "  FAIL AsByteSpan(ArrayBuffer): expected a 4-byte span\n");
    return false;
  }

  return true;
}

// AsByteSpan is deliberately narrower than "any ArrayBufferView" (see its
// own comment above) -- a Float64Array must be rejected, not silently
// reinterpreted as raw bytes.
static bool SelfTest_AsByteSpanRejectsOtherTypedArray(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "new Float64Array(2)", &val)) {
    fprintf(stderr, "  FAIL AsByteSpan(Float64Array): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::Span<const forge::core::u8>> result =
      AsByteSpan(cx, val);

  if (!result.HasError() ||
      result.Error().Code() != forge::core::ErrorCode::InvalidArgument) {
    fprintf(stderr,
            "  FAIL AsByteSpan(Float64Array): expected InvalidArgument\n");
    return false;
  }

  return true;
}

static bool SelfTest_AsByteSpanRejectsNonObject(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(cx, "5", &val)) {
    fprintf(stderr, "  FAIL AsByteSpan(number): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  forge::core::Result<forge::core::Span<const forge::core::u8>> result =
      AsByteSpan(cx, val);

  if (!result.HasError() ||
      result.Error().Code() != forge::core::ErrorCode::InvalidArgument) {
    fprintf(stderr, "  FAIL AsByteSpan(number): expected InvalidArgument\n");
    return false;
  }

  return true;
}

static bool SelfTest_ThrowJsErrorBasicFields(JSContext* cx) {
  forge::core::Result<forge::core::Path> pathResult =
      forge::core::Path::Create(forge::core::StringView("some/file.txt"));

  if (pathResult.HasError()) {
    fprintf(stderr,
            "  FAIL ThrowJsError(basic): test setup Path::Create failed\n");
    return false;
  }

  const forge::core::Error err(forge::core::ErrorCode::NotFound);
  ThrowJsError(cx, err, "readFileSync", &pathResult.Value());

  if (!JS_IsExceptionPending(cx)) {
    fprintf(stderr, "  FAIL ThrowJsError(basic): no exception pending\n");
    return false;
  }

  JS::RootedValue excVal(cx);
  if (!JS_GetPendingException(cx, &excVal) || !excVal.isObject()) {
    fprintf(stderr,
            "  FAIL ThrowJsError(basic): pending exception is not an object\n");
    JS_ClearPendingException(cx);
    return false;
  }

  JS::RootedObject excObj(cx, &excVal.toObject());
  JS::RootedValue codeVal(cx);
  JS::RootedValue syscallVal(cx);
  JS::RootedValue pathVal(cx);
  bool ok = true;

  if (!JS_GetProperty(cx, excObj, "code", &codeVal) ||
      !JS_GetProperty(cx, excObj, "syscall", &syscallVal) ||
      !JS_GetProperty(cx, excObj, "path", &pathVal)) {
    fprintf(stderr, "  FAIL ThrowJsError(basic): could not read properties\n");
    ok = false;
  } else {
    bool match = false;
    if (!codeVal.isString() ||
        !JS_StringEqualsAscii(cx, codeVal.toString(), "NotFound", &match) ||
        !match) {
      fprintf(stderr, "  FAIL ThrowJsError(basic): .code != \"NotFound\"\n");
      ok = false;
    }

    match = false;
    if (!syscallVal.isString() ||
        !JS_StringEqualsAscii(cx, syscallVal.toString(), "readFileSync",
                              &match) ||
        !match) {
      fprintf(stderr,
              "  FAIL ThrowJsError(basic): .syscall != \"readFileSync\"\n");
      ok = false;
    }

    match = false;
    if (!pathVal.isString() ||
        !JS_StringEqualsAscii(cx, pathVal.toString(), "some/file.txt", &match) ||
        !match) {
      fprintf(stderr,
              "  FAIL ThrowJsError(basic): .path != \"some/file.txt\"\n");
      ok = false;
    }
  }

  JS_ClearPendingException(cx);
  return ok;
}

static bool SelfTest_ThrowJsErrorPlatformErrorNativeCode(JSContext* cx) {
  const forge::core::Error err(forge::core::ErrorCode::PlatformError, 5);
  ThrowJsError(cx, err, "statSync");

  if (!JS_IsExceptionPending(cx)) {
    fprintf(stderr,
            "  FAIL ThrowJsError(PlatformError): no exception pending\n");
    return false;
  }

  JS::RootedValue excVal(cx);
  if (!JS_GetPendingException(cx, &excVal) || !excVal.isObject()) {
    fprintf(stderr,
            "  FAIL ThrowJsError(PlatformError): pending exception is not "
            "an object\n");
    JS_ClearPendingException(cx);
    return false;
  }

  JS::RootedObject excObj(cx, &excVal.toObject());
  JS::RootedValue codeVal(cx);
  JS::RootedValue nativeCodeVal(cx);
  bool ok = true;

  if (!JS_GetProperty(cx, excObj, "code", &codeVal) ||
      !JS_GetProperty(cx, excObj, "nativeCode", &nativeCodeVal)) {
    fprintf(stderr,
            "  FAIL ThrowJsError(PlatformError): could not read properties\n");
    ok = false;
  } else {
    bool match = false;
    if (!codeVal.isString() ||
        !JS_StringEqualsAscii(cx, codeVal.toString(), "PlatformError", &match) ||
        !match) {
      fprintf(stderr,
              "  FAIL ThrowJsError(PlatformError): .code != \"PlatformError\"\n");
      ok = false;
    }

    double nativeCodeNum = 0;
    if (!JS::ToNumber(cx, nativeCodeVal, &nativeCodeNum) || nativeCodeNum != 5) {
      fprintf(stderr,
              "  FAIL ThrowJsError(PlatformError): .nativeCode != 5\n");
      ok = false;
    }
  }

  JS_ClearPendingException(cx);
  return ok;
}

// Runs every case above in sequence, printing PASS/FAIL per case, and
// returns true only if every one passed. Invoked via `forge --self-test`
// (see main()'s CLI dispatch below), which now also runs
// RunFsSmokeTests(cx) (Phase 7.3) afterward and prints one combined
// "ALL PASSED"/"FAILURES ABOVE" summary across both suites -- this
// function used to print that summary itself, but doing so here would
// print a possibly-false "ALL PASSED" before the fs suite (which runs
// after this one returns) has even had a chance to fail.
static bool RunMarshallingSmokeTests(JSContext* cx) {
  struct Case {
    const char* name;
    bool (*fn)(JSContext*);
  };

  const Case cases[] = {
      {"ToForgeString(literal)", SelfTest_ToForgeStringFromLiteral},
      {"ToForgeString(number)", SelfTest_ToForgeStringFromNumber},
      {"ToForgeString(symbol) fails cleanly", SelfTest_ToForgeStringSymbolFails},
      {"FromForgeString round-trip", SelfTest_FromForgeStringRoundTrip},
      {"Uint8ArrayFromBytes", SelfTest_Uint8ArrayFromBytes},
      {"AsByteSpan(Uint8Array)", SelfTest_AsByteSpanUint8Array},
      {"AsByteSpan(ArrayBuffer)", SelfTest_AsByteSpanArrayBuffer},
      {"AsByteSpan rejects Float64Array", SelfTest_AsByteSpanRejectsOtherTypedArray},
      {"AsByteSpan rejects non-object", SelfTest_AsByteSpanRejectsNonObject},
      {"ThrowJsError basic fields", SelfTest_ThrowJsErrorBasicFields},
      {"ThrowJsError PlatformError nativeCode",
       SelfTest_ThrowJsErrorPlatformErrorNativeCode},
  };

  bool allOk = true;

  for (const Case& c : cases) {
    const bool ok = c.fn(cx);
    printf("[self-test] %-40s %s\n", c.name, ok ? "PASS" : "FAIL");
    allOk = allOk && ok;
  }

  return allOk;
}

//==============================================================================
// Phase 7.9 runtime-safety self-tests -- run via `forge --self-test`.
//
// Each case evaluates a small script that must return the string "ok".
// Exit-code behaviour (uncaught errors and unhandled rejections exit 1)
// cannot be tested inside this process; tests/run-runtime-tests.ps1
// covers it by running forge.exe on the scripts in tests/.
//==============================================================================

static bool ExpectScriptReturnsOk(JSContext* cx, const char* label, const char* script) {
  JS::RootedValue rval(cx);

  if (!EvaluateExpression(cx, script, &rval)) {
    fprintf(stderr, "  FAIL %s: script threw\n", label);
    ReportPendingException(cx, label);
    return false;
  }

  forge::core::Result<forge::core::String> text = ToForgeString(cx, rval);

  if (text.HasError()) {
    JS_ClearPendingException(cx);
    fprintf(stderr, "  FAIL %s: result is not a string\n", label);
    return false;
  }

  if (text.Value().View() != forge::core::StringView("ok")) {
    fprintf(stderr, "  FAIL %s: got '%s'\n", label, text.Value().CStr());
    return false;
  }

  return true;
}

static bool SelfTest_SetTimeoutWithoutDelay(JSContext* cx) {
  return ExpectScriptReturnsOk(cx, "setTimeout(fn) without delay",
      "(() => { const id = setTimeout(() => {}); clearTimeout(id);"
      "  return typeof id === 'number' ? 'ok' : 'id is ' + typeof id; })()");
}

static bool SelfTest_SetTimeoutRejectsNonCallable(JSContext* cx) {
  return ExpectScriptReturnsOk(cx, "setTimeout(non-function) throws TypeError",
      "(() => { try { setTimeout(); return 'no throw'; }"
      "  catch (e) { if (!(e instanceof TypeError)) return 'wrong error: ' + e; }"
      "  try { setInterval('code', 1); return 'no throw (string)'; }"
      "  catch (e) { return e instanceof TypeError ? 'ok' : 'wrong error: ' + e; } })()");
}

static bool SelfTest_ClearInterval(JSContext* cx) {
  return ExpectScriptReturnsOk(cx, "clearInterval",
      "(() => { const id = setInterval(() => {}, 1000); clearInterval(id); clearInterval();"
      " return typeof clearInterval === 'function' ? 'ok' : 'missing'; })()");
}

// Phase 8.2: HardenProcess() turned these on before main() did anything.
static bool SelfTest_ProcessMitigations(JSContext* cx) {
  (void)cx;
  const forge::core::platform::MitigationStatus status =
      forge::core::platform::QueryMitigations();

  if (!status.noRemoteImages || !status.noLowLabelImages || !status.preferSystem32Images ||
      !status.extensionPointsDisabled) {
    fprintf(stderr,
            "  FAIL process mitigations: noRemoteImages=%d noLowLabelImages=%d "
            "preferSystem32Images=%d extensionPointsDisabled=%d\n",
            status.noRemoteImages, status.noLowLabelImages, status.preferSystem32Images,
            status.extensionPointsDisabled);
    return false;
  }

  return true;
}

static bool SelfTest_ClearTimeoutWithoutArgument(JSContext* cx) {
  return ExpectScriptReturnsOk(cx, "clearTimeout() without argument",
      "(() => { clearTimeout(); clearTimeout(undefined); return 'ok'; })()");
}

static bool SelfTest_QueueMicrotaskRejectsNonCallable(JSContext* cx) {
  return ExpectScriptReturnsOk(cx, "queueMicrotask(1) throws TypeError",
      "(() => { try { queueMicrotask(1); return 'no throw'; }"
      "  catch (e) { return e instanceof TypeError ? 'ok' : 'wrong error: ' + e; } })()");
}

static bool SelfTest_SharedArrayBufferDisabled(JSContext* cx) {
  return ExpectScriptReturnsOk(cx, "SharedArrayBuffer is disabled",
      "typeof SharedArrayBuffer === 'undefined' ? 'ok' : 'SharedArrayBuffer exists'");
}

// Flips the process-wide code-generation policy for the duration of one
// script and restores it afterwards, so the hook is proven installed.
static bool SelfTest_CodeGenerationPolicy(JSContext* cx) {
  const CodeGenerationPolicy saved = g_codeGenPolicy;
  bool ok = true;

  g_codeGenPolicy.allowStrings = true;
  ok = ExpectScriptReturnsOk(cx, "eval allowed by default",
           "eval('1 + 1') === 2 ? 'ok' : 'eval returned the wrong value'") && ok;

  g_codeGenPolicy.allowStrings = false;
  ok = ExpectScriptReturnsOk(cx, "eval/new Function blocked by policy",
           "(() => { try { eval('1'); return 'eval ran'; } catch (e) {"
           "    if (!(e instanceof EvalError)) return 'wrong error: ' + e; }"
           "  try { new Function('return 1'); return 'Function ran'; } catch (e) {"
           "    return e instanceof EvalError ? 'ok' : 'wrong error: ' + e; } })()") && ok;

  g_codeGenPolicy = saved;
  g_codeGenPolicy.allowWasm = false;
  ok = ExpectScriptReturnsOk(cx, "WebAssembly blocked by policy",
           "(() => { try { new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]));"
           "  return 'compiled'; } catch (e) { return 'ok'; } })()") && ok;

  g_codeGenPolicy = saved;
  return ok;
}

static bool RunRuntimeSafetySmokeTests(JSContext* cx) {
  struct Case {
    const char* name;
    bool (*fn)(JSContext*);
  };

  const Case cases[] = {
      {"setTimeout(fn) without delay", SelfTest_SetTimeoutWithoutDelay},
      {"setTimeout(non-function) TypeError", SelfTest_SetTimeoutRejectsNonCallable},
      {"clearTimeout() without argument", SelfTest_ClearTimeoutWithoutArgument},
      {"clearInterval", SelfTest_ClearInterval},
      {"process mitigation policies (R22)", SelfTest_ProcessMitigations},
      {"queueMicrotask(1) TypeError", SelfTest_QueueMicrotaskRejectsNonCallable},
      {"SharedArrayBuffer disabled", SelfTest_SharedArrayBufferDisabled},
      {"code generation policy hook", SelfTest_CodeGenerationPolicy},
  };

  bool allOk = true;

  for (const Case& c : cases) {
    const bool ok = c.fn(cx);
    printf("[self-test] %-40s %s\n", c.name, ok ? "PASS" : "FAIL");
    allOk = allOk && ok;
  }

  return allOk;
}

// (Phase 8.3: the fs natives moved to runtime/Fs.cpp, on top of the
// handle-based kavach/SecureFs.cpp.)


//==============================================================================
// The Forge namespace (Phase 8)
//
//   Forge.version            "0.1.0"
//   Forge.platform           "windows"
//   Forge.args               frozen array of the script's arguments
//   Forge.exitCode           exit code used when the script ends normally
//   Forge.exit([code])       end the process now (pending timers, I/O and
//                            microtasks are dropped; finally blocks do not run)
//   Forge.env.get(name)      a variable's value, or undefined
//   Forge.env.has(name)      whether a variable is set
//   Forge.env.toObject()     every variable, as a plain object
//   Forge.stdout.write(data) write a string (as UTF-8) or bytes; returns the
//   Forge.stderr.write(data) number of bytes written
//   Forge.stdout.isTerminal() / Forge.stderr.isTerminal()
//   Forge.addSignalListener(name, fn) / Forge.removeSignalListener(name, fn)
//                            name is "SIGINT" (Ctrl+C) or "SIGBREAK" (Ctrl+Break)
//
// There is deliberately no Node-style `process` object. The namespace and
// its sub-objects are frozen, so no script can replace these functions.
// Environment access is checked by Kavach per variable (Phase 8.2).
//==============================================================================

static const char kForgeVersion[] = "0.1.0";

// The script's own arguments, as UTF-8, set by ForgeMain before any script runs.
static char** g_scriptArgs = nullptr;
static int g_scriptArgCount = 0;

// Exit codes are limited to 0-255 so scripts behave the same on Windows and
// (from the Linux port on) POSIX systems.
static bool ToExitCode(JSContext* cx, JS::HandleValue value, const char* what, int* out) {
  if (!value.isNumber()) {
    char message[96];
    snprintf(message, sizeof(message), "%s must be a number", what);
    return ThrowTypeError(cx, message);
  }

  const double number = value.toNumber();

  if (!(number >= 0 && number <= 255) || number != static_cast<double>(static_cast<int>(number))) {
    char message[96];
    snprintf(message, sizeof(message), "%s must be a whole number from 0 to 255", what);
    return ThrowRangeError(cx, message);
  }

  *out = static_cast<int>(number);
  return true;
}

static bool ForgeExit(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  int code = g_exitCode;

  if (args.hasDefined(0) && !ToExitCode(cx, args[0], "Forge.exit: the exit code", &code)) {
    return false;
  }

  RequestExit(code);

  // Returning false with no exception pending is an uncatchable error: the
  // whole script unwinds at once and nothing else runs.
  return false;
}

static bool ForgeGetExitCode(JSContext* cx, unsigned argc, JS::Value* vp) {
  (void)cx;
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  args.rval().setInt32(g_exitCode);
  return true;
}

static bool ForgeSetExitCode(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  int code = 0;

  if (args.hasDefined(0) && !ToExitCode(cx, args[0], "Forge.exitCode", &code)) {
    return false;
  }

  g_exitCode = code;
  args.rval().setUndefined();
  return true;
}

// Reads a required string argument as UTF-8; throws a TypeError otherwise.
static bool RequireStringArg(JSContext* cx, const JS::CallArgs& args, unsigned index,
                             const char* what, forge::core::String& out) {
  if (!args.get(index).isString()) {
    char message[128];
    snprintf(message, sizeof(message), "%s must be a string", what);
    ThrowTypeError(cx, message);
    DefineStringOnPendingError(cx, "code", "InvalidArgument");
    return false;
  }

  return forge::runtime::AppendStringUtf8(cx, args[index].toString(), out);
}

static bool RequireEnvName(JSContext* cx, const JS::CallArgs& args, const char* function,
                           forge::core::String& name) {
  char what[64];
  snprintf(what, sizeof(what), "%s: the variable name", function);

  if (!RequireStringArg(cx, args, 0, what, name)) {
    return false;
  }

  if (!forge::core::platform::IsValidEnvName(name.View())) {
    char message[128];
    snprintf(message, sizeof(message),
             "%s: the variable name must not be empty or contain '=' or NUL", function);
    ThrowTypeError(cx, message);
    DefineStringOnPendingError(cx, "code", "InvalidArgument");
    return false;
  }

  return true;
}

// Phase 8.2: one variable at a time, as granted by --allow-env.
static bool CheckEnvAccess(JSContext* cx, forge::kavach::Op op, const forge::core::String& name) {
  forge::kavach::Denial denial;

  // Phase 9.4 (D24): with the policy of the realm this native belongs to.
  if (forge::kavach::CheckEnv(forge::runtime::CurrentPolicy(cx), op, name.View(), denial)
          .HasError()) {
    return ThrowKavachDenial(cx, op, denial);
  }

  return true;
}

static bool ForgeEnvGet(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  forge::core::String name;

  if (!RequireEnvName(cx, args, "Forge.env.get", name) ||
      !CheckEnvAccess(cx, forge::kavach::Op::EnvGet, name)) {
    return false;
  }

  forge::core::String value;
  forge::core::Result<bool> found = forge::core::platform::GetEnv(name.View(), value);

  if (found.HasError()) {
    ThrowJsError(cx, found.Error(), "Forge.env.get");
    return false;
  }

  if (!found.Value()) {
    args.rval().setUndefined();
    return true;
  }

  JSString* str = FromForgeString(cx, value.View());

  if (!str) {
    return false;
  }

  args.rval().setString(str);
  return true;
}

static bool ForgeEnvHas(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  forge::core::String name;

  if (!RequireEnvName(cx, args, "Forge.env.has", name) ||
      !CheckEnvAccess(cx, forge::kavach::Op::EnvHas, name)) {
    return false;
  }

  forge::core::String value;
  forge::core::Result<bool> found = forge::core::platform::GetEnv(name.View(), value);

  if (found.HasError()) {
    ThrowJsError(cx, found.Error(), "Forge.env.has");
    return false;
  }

  args.rval().setBoolean(found.Value());
  return true;
}

static bool ForgeEnvToObject(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

  // Phase 8.2: needs --allow-env with no list.
  forge::kavach::Denial denial;

  if (forge::kavach::CheckEnvAll(forge::runtime::CurrentPolicy(cx),
                                 forge::kavach::Op::EnvToObject, denial)
          .HasError()) {
    return ThrowKavachDenial(cx, forge::kavach::Op::EnvToObject, denial);
  }

  forge::core::Result<forge::core::Vector<forge::core::platform::EnvEntry>> entries =
      forge::core::platform::ListEnv();

  if (entries.HasError()) {
    ThrowJsError(cx, entries.Error(), "Forge.env.toObject");
    return false;
  }

  JS::RootedObject result(cx, JS_NewPlainObject(cx));

  if (!result) {
    return false;
  }

  JS::RootedString name(cx);
  JS::RootedId id(cx);
  JS::RootedValue value(cx);

  for (forge::core::Size i = 0; i < entries.Value().Size(); ++i) {
    const forge::core::platform::EnvEntry& entry = entries.Value()[i];
    name = FromForgeString(cx, entry.name.View());

    if (!name || !JS_StringToId(cx, name, &id)) {
      return false;
    }

    JSString* valueStr = FromForgeString(cx, entry.value.View());

    if (!valueStr) {
      return false;
    }

    value.setString(valueStr);

    // Define, not set: a variable named "__proto__" must not change the
    // object's prototype.
    if (!JS_DefinePropertyById(cx, result, id, value, JSPROP_ENUMERATE)) {
      return false;
    }
  }

  args.rval().setObject(*result);
  return true;
}

// Shared by Forge.stdout.write and Forge.stderr.write.
static bool WriteToStdStream(JSContext* cx, const JS::CallArgs& args,
                             forge::core::platform::StdStream stream, const char* function) {
  if (args.get(0).isString()) {
    forge::core::String text;

    if (!forge::runtime::AppendStringUtf8(cx, args[0].toString(), text)) {
      return false;
    }

    forge::core::Result<void> written =
        forge::core::platform::WriteStd(stream, text.Data(), text.Size());

    if (written.HasError()) {
      ThrowJsError(cx, written.Error(), function);
      return false;
    }

    args.rval().setNumber(static_cast<double>(text.Size()));
    return true;
  }

  forge::core::Result<forge::core::Span<const forge::core::u8>> bytes =
      AsByteSpan(cx, args.get(0));

  if (bytes.HasError()) {
    char message[128];
    snprintf(message, sizeof(message), "%s: data must be a string, Uint8Array or ArrayBuffer",
             function);
    return ThrowTypeError(cx, message);
  }

  // Nothing below can run script or GC, so the span stays valid.
  const forge::core::Size size = bytes.Value().Size();
  forge::core::Result<void> written = forge::core::platform::WriteStd(
      stream, reinterpret_cast<const char*>(bytes.Value().Data()), size);

  if (written.HasError()) {
    ThrowJsError(cx, written.Error(), function);
    return false;
  }

  args.rval().setNumber(static_cast<double>(size));
  return true;
}

static bool ForgeStdoutWrite(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  return WriteToStdStream(cx, args, forge::core::platform::StdStream::Out, "Forge.stdout.write");
}

static bool ForgeStderrWrite(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  return WriteToStdStream(cx, args, forge::core::platform::StdStream::Err, "Forge.stderr.write");
}

static bool ForgeStdoutIsTerminal(JSContext* cx, unsigned argc, JS::Value* vp) {
  (void)cx;
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  args.rval().setBoolean(forge::core::platform::IsTerminal(forge::core::platform::StdStream::Out));
  return true;
}

static bool ForgeStderrIsTerminal(JSContext* cx, unsigned argc, JS::Value* vp) {
  (void)cx;
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  args.rval().setBoolean(forge::core::platform::IsTerminal(forge::core::platform::StdStream::Err));
  return true;
}

// Validates (signal name, listener) for add/removeSignalListener.
static bool GetSignalArgs(JSContext* cx, const JS::CallArgs& args, const char* function,
                          int* signal, JS::MutableHandleObject callback) {
  forge::core::String name;
  char what[96];
  snprintf(what, sizeof(what), "%s: the signal name", function);

  if (!RequireStringArg(cx, args, 0, what, name)) {
    return false;
  }

  *signal = -1;

  for (int i = 0; i < kSignalCount; ++i) {
    if (name.View() == forge::core::StringView(kSignalNames[i])) {
      *signal = i;
    }
  }

  if (*signal < 0) {
    char message[160];
    snprintf(message, sizeof(message),
             "%s: unsupported signal; on Windows use \"SIGINT\" or \"SIGBREAK\"", function);
    return ThrowTypeError(cx, message);
  }

  if (!args.get(1).isObject() || !JS::IsCallable(&args[1].toObject())) {
    char message[96];
    snprintf(message, sizeof(message), "%s: the listener must be a function", function);
    return ThrowTypeError(cx, message);
  }

  callback.set(&args[1].toObject());
  return true;
}

static bool ForgeAddSignalListener(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  int signal = 0;
  JS::RootedObject callback(cx);

  if (!GetSignalArgs(cx, args, "Forge.addSignalListener", &signal, &callback)) {
    return false;
  }

  if (!GetRuntime(cx)->AddSignalListener(signal, callback)) {
    JS_ReportOutOfMemory(cx);
    return false;
  }

  args.rval().setUndefined();
  return true;
}

static bool ForgeRemoveSignalListener(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
  int signal = 0;
  JS::RootedObject callback(cx);

  if (!GetSignalArgs(cx, args, "Forge.removeSignalListener", &signal, &callback)) {
    return false;
  }

  GetRuntime(cx)->RemoveSignalListener(signal, callback);
  args.rval().setUndefined();
  return true;
}

static const JSFunctionSpec kForgeMethods[] = {
    JS_FN("exit", ForgeExit, 1, JSPROP_ENUMERATE),
    JS_FN("addSignalListener", ForgeAddSignalListener, 2, JSPROP_ENUMERATE),
    JS_FN("removeSignalListener", ForgeRemoveSignalListener, 2, JSPROP_ENUMERATE),
    JS_FS_END,
};

static const JSFunctionSpec kForgeEnvMethods[] = {
    JS_FN("get", ForgeEnvGet, 1, JSPROP_ENUMERATE),
    JS_FN("has", ForgeEnvHas, 1, JSPROP_ENUMERATE),
    JS_FN("toObject", ForgeEnvToObject, 0, JSPROP_ENUMERATE),
    JS_FS_END,
};

static const JSFunctionSpec kForgeStdoutMethods[] = {
    JS_FN("write", ForgeStdoutWrite, 1, JSPROP_ENUMERATE),
    JS_FN("isTerminal", ForgeStdoutIsTerminal, 0, JSPROP_ENUMERATE),
    JS_FS_END,
};

static const JSFunctionSpec kForgeStderrMethods[] = {
    JS_FN("write", ForgeStderrWrite, 1, JSPROP_ENUMERATE),
    JS_FN("isTerminal", ForgeStderrIsTerminal, 0, JSPROP_ENUMERATE),
    JS_FS_END,
};

// Creates a frozen object holding `methods` and stores it as forge[name].
static bool DefineFrozenSubObject(JSContext* cx, JS::HandleObject forge, const char* name,
                                  const JSFunctionSpec* methods) {
  JS::RootedObject obj(cx, JS_NewPlainObject(cx));

  return obj && JS_DefineFunctions(cx, obj, methods) && JS_FreezeObject(cx, obj) &&
         JS_DefineProperty(cx, forge, name, obj, JSPROP_ENUMERATE | JSPROP_READONLY |
                                                     JSPROP_PERMANENT);
}

static bool DefineForgeNamespace(JSContext* cx, JS::HandleObject global) {
  JS::RootedObject forge(cx, JS_NewPlainObject(cx));

  if (!forge || !JS_DefineFunctions(cx, forge, kForgeMethods) ||
      !DefineFrozenSubObject(cx, forge, "env", kForgeEnvMethods) ||
      !DefineFrozenSubObject(cx, forge, "stdout", kForgeStdoutMethods) ||
      !DefineFrozenSubObject(cx, forge, "stderr", kForgeStderrMethods)) {
    return false;
  }

  const unsigned constant = JSPROP_ENUMERATE | JSPROP_READONLY | JSPROP_PERMANENT;

  JS::RootedString version(cx, JS_NewStringCopyZ(cx, kForgeVersion));
  JS::RootedString platform(cx, JS_NewStringCopyZ(cx, "windows"));

  if (!version || !platform || !JS_DefineProperty(cx, forge, "version", version, constant) ||
      !JS_DefineProperty(cx, forge, "platform", platform, constant)) {
    return false;
  }

  if (!JS_DefineProperty(cx, forge, "exitCode", ForgeGetExitCode, ForgeSetExitCode,
                         JSPROP_ENUMERATE)) {
    return false;
  }

  JS::RootedValueVector argValues(cx);

  for (int i = 0; i < g_scriptArgCount; ++i) {
    JSString* arg = FromForgeString(cx, forge::core::StringView(g_scriptArgs[i]));

    if (!arg || !argValues.append(JS::StringValue(arg))) {
      if (!JS_IsExceptionPending(cx)) {
        JS_ReportOutOfMemory(cx);
      }

      return false;
    }
  }

  JS::RootedObject argsArray(cx, JS::NewArrayObject(cx, argValues));

  if (!argsArray || !JS_FreezeObject(cx, argsArray) ||
      !JS_DefineProperty(cx, forge, "args", argsArray, constant)) {
    return false;
  }

  if (!JS_FreezeObject(cx, forge)) {
    return false;
  }

  // Writable and configurable on the global, like console; the object
  // itself cannot be changed.
  return JS_DefineProperty(cx, global, "Forge", forge, 0);
}

//==============================================================================
// Phase 7.3 smoke tests -- run via `forge --self-test` (see main()'s CLI
// dispatch below), immediately after the Phase 7.2 marshalling suite.
// Exercises every fs.*Sync method above through the real JS-visible
// globalThis.fs surface (each case is a JS snippet run via
// EvaluateExpression, exactly like Phase 7.2's suite above) against real
// files under a scratch directory relative to whatever cwd `forge
// --self-test` is run from. Fulfills Fs.md's own Acceptance Criteria: "at
// least one success path and one failure path per method."
//
// Fixtures are deliberately deterministic, fixed-name paths (no
// Date.now()/Math.random()) so repeated runs don't accumulate garbage --
// each case either truncates its own file on write (FileMode::Write) or
// explicitly tolerates the one idempotency edge case that isn't already
// handled by forge-core itself (File::MakeDirectory's non-recursive
// AlreadyExists on a second run -- see SelfTest_FsMkdirSyncNonRecursive
// below). The scratch directory itself is never removed (fs.rmSync is
// file-removal only, per Fs.md's Non-Goals) -- a harmless, documented
// byproduct of running this suite.
//==============================================================================

static const char* kFsScratchDir = "forge-selftest-fs-scratch";

// Phase 8.2: granted to the self-test, and never set.
static const char kSelfTestUnsetEnv[] = "FORGE_SELF_TEST_UNSET_8f2c";

// Ensures the scratch directory exists, via forge-core directly (not
// through fs.mkdirSync -- that's exercised by its own test cases below,
// and shouldn't be entangled with fixture setup every other case relies
// on).
static bool SelfTest_FsEnsureScratchDir() {
  forge::core::Result<forge::core::Path> dir =
      forge::core::Path::Create(forge::core::StringView(kFsScratchDir));

  if (dir.HasError()) {
    fprintf(stderr, "  FAIL fs scratch dir: Path::Create failed\n");
    return false;
  }

  forge::core::Result<void> created = forge::core::File::CreateDirectories(dir.Value());

  if (created.HasError()) {
    fprintf(stderr, "  FAIL fs scratch dir: CreateDirectories failed\n");
    return false;
  }

  return true;
}

// Shared by every failure-path case below: asserts an exception is
// currently pending on `cx` and that its `.code` property (set by
// ThrowJsError -- see JsBindings.md) equals `expectedCode`. Does not clear
// the exception -- every caller does that itself right after, matching
// Phase 7.2's SelfTest_ThrowJsError* cases above.
static bool CheckPendingErrorCode(JSContext* cx, const char* label,
                                  const char* expectedCode) {
  if (!JS_IsExceptionPending(cx)) {
    fprintf(stderr, "  FAIL %s: no exception pending\n", label);
    return false;
  }

  JS::RootedValue excVal(cx);
  if (!JS_GetPendingException(cx, &excVal) || !excVal.isObject()) {
    fprintf(stderr, "  FAIL %s: pending exception is not an object\n", label);
    return false;
  }

  JS::RootedObject excObj(cx, &excVal.toObject());
  JS::RootedValue codeVal(cx);

  if (!JS_GetProperty(cx, excObj, "code", &codeVal)) {
    fprintf(stderr, "  FAIL %s: could not read .code\n", label);
    return false;
  }

  bool match = false;
  if (!codeVal.isString() ||
      !JS_StringEqualsAscii(cx, codeVal.toString(), expectedCode, &match) || !match) {
    fprintf(stderr, "  FAIL %s: .code != \"%s\"\n", label, expectedCode);
    return false;
  }

  return true;
}

// --- Success paths ---

static bool SelfTest_FsWriteFileSyncStringThenReadBytes(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/roundtrip.txt', 'Hello, Forge!');"
      "  return fs.readFileSync('forge-selftest-fs-scratch/roundtrip.txt');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL writeFileSync(string)+readFileSync(bytes): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  if (!val.isObject()) {
    fprintf(stderr, "  FAIL writeFileSync(string)+readFileSync(bytes): result is not an object\n");
    return false;
  }

  JS::RootedObject obj(cx, &val.toObject());

  if (!JS_IsUint8Array(obj)) {
    fprintf(stderr, "  FAIL writeFileSync(string)+readFileSync(bytes): result is not a Uint8Array\n");
    return false;
  }

  JS::AutoCheckCannotGC nogc(cx);
  bool isSharedMemory = false;
  uint8_t* data = JS_GetUint8ArrayData(obj, &isSharedMemory, nogc);
  const size_t length = JS_GetTypedArrayByteLength(obj);

  const char* expected = "Hello, Forge!";
  const size_t expectedLen = strlen(expected);

  if (length != expectedLen || memcmp(data, expected, expectedLen) != 0) {
    fprintf(stderr, "  FAIL writeFileSync(string)+readFileSync(bytes): content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsReadFileSyncUtf8Encoding(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/utf8.txt', 'utf8 round trip');"
      "  return fs.readFileSync('forge-selftest-fs-scratch/utf8.txt', 'utf8');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL readFileSync(utf8): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  bool match = false;
  if (!val.isString() ||
      !JS_StringEqualsAscii(cx, val.toString(), "utf8 round trip", &match) || !match) {
    fprintf(stderr, "  FAIL readFileSync(utf8): content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsWriteFileSyncUint8ArrayData(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/uint8array.txt', new Uint8Array([72, 105, 33]));"
      "  return fs.readFileSync('forge-selftest-fs-scratch/uint8array.txt', 'utf8');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL writeFileSync(Uint8Array): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  bool match = false;
  if (!val.isString() ||
      !JS_StringEqualsAscii(cx, val.toString(), "Hi!", &match) || !match) {
    fprintf(stderr, "  FAIL writeFileSync(Uint8Array): content mismatch\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsAppendFileSyncConcatenates(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/append.txt', 'abc');"
      "  fs.appendFileSync('forge-selftest-fs-scratch/append.txt', 'def');"
      "  return fs.readFileSync('forge-selftest-fs-scratch/append.txt', 'utf8');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL appendFileSync: evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  bool match = false;
  if (!val.isString() ||
      !JS_StringEqualsAscii(cx, val.toString(), "abcdef", &match) || !match) {
    fprintf(stderr, "  FAIL appendFileSync: content mismatch (expected \"abcdef\")\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsExistsSyncTrueForCreatedFile(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/exists.txt', 'x');"
      "  return fs.existsSync('forge-selftest-fs-scratch/exists.txt');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL existsSync(true): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  if (!val.isBoolean() || !val.toBoolean()) {
    fprintf(stderr, "  FAIL existsSync(true): expected true\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsExistsSyncFalseForMissingFile(JSContext* cx) {
  JS::RootedValue val(cx);

  if (!EvaluateExpression(
          cx, "fs.existsSync('forge-selftest-fs-scratch/definitely-does-not-exist.txt')",
          &val)) {
    fprintf(stderr, "  FAIL existsSync(false): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  if (!val.isBoolean() || val.toBoolean()) {
    fprintf(stderr, "  FAIL existsSync(false): expected false\n");
    return false;
  }

  return true;
}

// File::MakeDirectory (non-recursive) is not documented as idempotent --
// unlike CreateDirectories, it doesn't tolerate the target itself already
// existing (confirmed via File.cpp: a second CreateDirectoryW on the same
// path returns ERROR_ALREADY_EXISTS, mapped to ErrorCode::AlreadyExists).
// Running this suite twice in a row against the same on-disk scratch
// directory is expected and normal, so this case tolerates that one
// specific, documented outcome rather than treating it as a failure -- the
// postcondition checked below (the directory exists) holds either way.
static bool SelfTest_FsMkdirSyncNonRecursive(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  try {"
      "    fs.mkdirSync('forge-selftest-fs-scratch/mkdir-plain');"
      "  } catch (e) {"
      "    if (e.code !== 'AlreadyExists') { throw e; }"
      "  }"
      "  return fs.existsSync('forge-selftest-fs-scratch/mkdir-plain');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL mkdirSync(non-recursive): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  if (!val.isBoolean() || !val.toBoolean()) {
    fprintf(stderr, "  FAIL mkdirSync(non-recursive): directory does not exist afterward\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsMkdirSyncRecursiveNestedDirs(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.mkdirSync('forge-selftest-fs-scratch/mkdir-recursive/a/b/c', { recursive: true });"
      "  return fs.existsSync('forge-selftest-fs-scratch/mkdir-recursive/a/b/c');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL mkdirSync(recursive): evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  if (!val.isBoolean() || !val.toBoolean()) {
    fprintf(stderr, "  FAIL mkdirSync(recursive): nested directory does not exist afterward\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsRmSyncRemovesFile(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/rm-me.txt', 'temp');"
      "  fs.rmSync('forge-selftest-fs-scratch/rm-me.txt');"
      "  return fs.existsSync('forge-selftest-fs-scratch/rm-me.txt');"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL rmSync: evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  if (!val.isBoolean() || val.toBoolean()) {
    fprintf(stderr, "  FAIL rmSync: file still exists after removal\n");
    return false;
  }

  return true;
}

static bool SelfTest_FsStatSyncReportsSize(JSContext* cx) {
  JS::RootedValue val(cx);

  const char* expr =
      "(() => {"
      "  fs.writeFileSync('forge-selftest-fs-scratch/stat-me.txt', 'twelve bytes');"
      "  return fs.statSync('forge-selftest-fs-scratch/stat-me.txt').size;"
      "})()";

  if (!EvaluateExpression(cx, expr, &val)) {
    fprintf(stderr, "  FAIL statSync: evaluate failed\n");
    JS_ClearPendingException(cx);
    return false;
  }

  double size = 0;
  if (!JS::ToNumber(cx, val, &size) || size != 12) {
    fprintf(stderr, "  FAIL statSync: expected size 12, got a different value\n");
    return false;
  }

  return true;
}

// --- Failure paths (at least one per method, per Fs.md's Acceptance
// Criteria) ---

static bool SelfTest_FsReadFileSyncNotFoundFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(
          cx, "fs.readFileSync('forge-selftest-fs-scratch/definitely-does-not-exist.txt')",
          &val)) {
    fprintf(stderr, "  FAIL readFileSync(NotFound): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "readFileSync(NotFound)", "NotFound");
  JS_ClearPendingException(cx);
  return ok;
}

static bool SelfTest_FsWriteFileSyncInvalidDataFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(
          cx, "fs.writeFileSync('forge-selftest-fs-scratch/invalid-data.txt', 42)", &val)) {
    fprintf(stderr, "  FAIL writeFileSync(InvalidArgument): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "writeFileSync(InvalidArgument)", "InvalidArgument");
  JS_ClearPendingException(cx);
  return ok;
}

static bool SelfTest_FsAppendFileSyncMissingParentFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(
          cx,
          "fs.appendFileSync("
          "'forge-selftest-fs-scratch/definitely-missing-parent/child.txt', 'x')",
          &val)) {
    fprintf(stderr, "  FAIL appendFileSync(NotFound): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "appendFileSync(NotFound)", "NotFound");
  JS_ClearPendingException(cx);
  return ok;
}

// existsSync's own File::Exists call has no easy, portable way to force a
// genuine I/O-level failure from a self-test -- this instead exercises the
// binding's path-conversion failure path (ToForgePath on a Symbol, the
// same mechanism SelfTest_ToForgeStringSymbolFails above already proves
// correct), which is a real failure path through this exact binding, just
// not through File::Exists specifically. Documented here rather than
// silently presented as something it isn't.
static bool SelfTest_FsExistsSyncSymbolPathFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(cx, "fs.existsSync(Symbol('x'))", &val)) {
    fprintf(stderr, "  FAIL existsSync(InvalidArgument): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "existsSync(InvalidArgument)", "InvalidArgument");
  JS_ClearPendingException(cx);
  return ok;
}

static bool SelfTest_FsMkdirSyncMissingParentNonRecursiveFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(
          cx,
          "fs.mkdirSync("
          "'forge-selftest-fs-scratch/definitely-missing-parent/child')",
          &val)) {
    fprintf(stderr, "  FAIL mkdirSync(NotFound): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "mkdirSync(NotFound)", "NotFound");
  JS_ClearPendingException(cx);
  return ok;
}

static bool SelfTest_FsRmSyncNotFoundFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(
          cx, "fs.rmSync('forge-selftest-fs-scratch/definitely-does-not-exist.txt')", &val)) {
    fprintf(stderr, "  FAIL rmSync(NotFound): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "rmSync(NotFound)", "NotFound");
  JS_ClearPendingException(cx);
  return ok;
}

static bool SelfTest_FsStatSyncNotFoundFails(JSContext* cx) {
  JS::RootedValue val(cx);

  if (EvaluateExpression(
          cx, "fs.statSync('forge-selftest-fs-scratch/definitely-does-not-exist.txt')", &val)) {
    fprintf(stderr, "  FAIL statSync(NotFound): expected a thrown error\n");
    return false;
  }

  const bool ok = CheckPendingErrorCode(cx, "statSync(NotFound)", "NotFound");
  JS_ClearPendingException(cx);
  return ok;
}

// Runs every case above in sequence, printing PASS/FAIL per case (same
// convention as RunMarshallingSmokeTests above), and returns true only if
// every one passed -- including the scratch-dir fixture setup itself.
static bool RunFsSmokeTests(JSContext* cx) {
  if (!SelfTest_FsEnsureScratchDir()) {
    printf("[self-test] %-40s %s\n", "fs scratch dir setup", "FAIL");
    return false;
  }

  struct Case {
    const char* name;
    bool (*fn)(JSContext*);
  };

  const Case cases[] = {
      {"fs.writeFileSync(string)+readFileSync(bytes)",
       SelfTest_FsWriteFileSyncStringThenReadBytes},
      {"fs.readFileSync(utf8)", SelfTest_FsReadFileSyncUtf8Encoding},
      {"fs.writeFileSync(Uint8Array)", SelfTest_FsWriteFileSyncUint8ArrayData},
      {"fs.appendFileSync concatenates", SelfTest_FsAppendFileSyncConcatenates},
      {"fs.existsSync(true)", SelfTest_FsExistsSyncTrueForCreatedFile},
      {"fs.existsSync(false)", SelfTest_FsExistsSyncFalseForMissingFile},
      {"fs.mkdirSync(non-recursive)", SelfTest_FsMkdirSyncNonRecursive},
      {"fs.mkdirSync(recursive)", SelfTest_FsMkdirSyncRecursiveNestedDirs},
      {"fs.rmSync removes file", SelfTest_FsRmSyncRemovesFile},
      {"fs.statSync reports size", SelfTest_FsStatSyncReportsSize},
      {"fs.readFileSync fails (NotFound)", SelfTest_FsReadFileSyncNotFoundFails},
      {"fs.writeFileSync fails (InvalidArgument)", SelfTest_FsWriteFileSyncInvalidDataFails},
      {"fs.appendFileSync fails (NotFound)", SelfTest_FsAppendFileSyncMissingParentFails},
      {"fs.existsSync fails (InvalidArgument)", SelfTest_FsExistsSyncSymbolPathFails},
      {"fs.mkdirSync fails (NotFound)", SelfTest_FsMkdirSyncMissingParentNonRecursiveFails},
      {"fs.rmSync fails (NotFound)", SelfTest_FsRmSyncNotFoundFails},
      {"fs.statSync fails (NotFound)", SelfTest_FsStatSyncNotFoundFails},
  };

  bool allOk = true;

  for (const Case& c : cases) {
    const bool ok = c.fn(cx);
    printf("[self-test] %-40s %s\n", c.name, ok ? "PASS" : "FAIL");
    allOk = allOk && ok;
  }

  return allOk;
}

//==============================================================================
// Phase 7.5.5: async fs.* self-tests -- the formal `forge --self-test`
// replacement for manual-test-fs-async.js (Phase 7.5.3/7.5.4's interim,
// non-`--self-test` verification script; see that file's own header
// comment for why it existed and what it covers). Fulfills FsAsync.md's
// own Acceptance Criteria: "Promise-based self-tests should be required
// before considering the phase complete."
//
// Structurally new relative to every self-test suite above:
// RunMarshallingSmokeTests/RunFsSmokeTests never call Runtime::run() --
// each case calls a binding function directly (or evaluates an
// expression that completes synchronously) and inspects a Result<T> or a
// thrown exception immediately afterward. An async fs.* call can only be
// observed by actually letting the event loop run, so these tests instead
// (a) evaluate a script that queues one or more Promise chains, (b) call
// Runtime::run() to actually drive the loop to completion, and only then
// (c) inspect what happened.
//
// Since native code can't itself await a JS Promise, each self-test case
// ends its .then()/.catch() chain by calling a small native recording
// function (AsyncSelfTestRecord below, bound to
// globalThis.__asyncSelfTestRecord only for the duration of this suite --
// not part of Fs.md's JS-visible surface, and not defined outside the
// --self-test code path) with (name, passed, message). Results land in
// g_asyncSelfTestResults, a plain Vector this function points at only
// for the duration of each Evaluate()+run() cycle below -- same
// "main-thread-only, no lifetime overlap with any worker thread" rule
// every other JSAPI touch point in this file already follows, since
// AsyncSelfTestRecord only ever runs as a Promise reaction callback
// during jobQueue_.runJobs(cx_), never from a ThreadPool worker.
//==============================================================================

struct AsyncSelfTestResult {
  forge::core::String name;
  bool passed;
  forge::core::String message;
};

// Set only around each Evaluate()+run() cycle inside RunFsAsyncSmokeTests
// below; nullptr the rest of the time. Main-thread only, exactly like
// every other JSAPI-adjacent piece of global state in this file.
static forge::core::Vector<AsyncSelfTestResult>* g_asyncSelfTestResults = nullptr;

// globalThis.__asyncSelfTestRecord(name, passed, message) -- called from
// the JS side's .then()/.catch() handlers below, never directly by this
// file's C++. Bound with JS_DefineFunction only inside
// RunFsAsyncSmokeTests, so it's simply absent from any real script's
// globalThis.
static bool AsyncSelfTestRecord(JSContext* cx, unsigned argc, JS::Value* vp) {
  JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

  if (!g_asyncSelfTestResults) {
    // Only reachable if a script retained a reference to this function
    // past the Evaluate()+run() cycle that installed it, and called it
    // later -- not expected in practice, but a silent no-op is safer
    // here than dereferencing a null pointer.
    args.rval().setUndefined();
    return true;
  }

  forge::core::Result<forge::core::String> name = ToForgeString(cx, args.get(0));
  if (name.HasError()) {
    return false;
  }

  const bool passed = JS::ToBoolean(args.get(1));

  forge::core::Result<forge::core::String> message = ToForgeString(cx, args.get(2));
  if (message.HasError()) {
    return false;
  }

  forge::core::Result<void> pushed = g_asyncSelfTestResults->PushBack(AsyncSelfTestResult{
      std::move(name.Value()), passed, std::move(message.Value())});

  if (pushed.HasError()) {
    JS_ReportErrorASCII(cx, "__asyncSelfTestRecord: out of memory recording result");
    return false;
  }

  args.rval().setUndefined();
  return true;
}

// Fixture for the Runtime::run() lifetime-isolation probe (Group B)
// below: a file fs.readFile can succeed against, created directly
// through forge-core (not fs.writeFileSync -- that's Phase 7.3's own
// surface, deliberately not entangled with this fixture, same reasoning
// as SelfTest_FsEnsureScratchDir above). Independent of whatever Group A
// leaves behind, so Group B never depends on Group A having run first.
static bool SelfTest_FsAsyncEnsureProbeFixture() {
  forge::core::Result<forge::core::Path> path = forge::core::Path::Create(
      forge::core::StringView("forge-selftest-fs-scratch/selftest-async-lifetime-probe.txt"));

  if (path.HasError()) {
    fprintf(stderr, "  FAIL fs async self-test probe fixture: Path::Create failed\n");
    return false;
  }

  forge::core::Result<forge::core::File> file =
      forge::core::File::Open(path.Value(), forge::core::FileMode::Write);

  if (file.HasError()) {
    fprintf(stderr, "  FAIL fs async self-test probe fixture: File::Open failed\n");
    return false;
  }

  const char* contents = "lifetime-probe";
  const forge::core::Result<forge::core::File::SizeType> written = file.Value().Write(
      forge::core::Span<const forge::core::u8>(
          reinterpret_cast<const forge::core::u8*>(contents), strlen(contents)));

  // A file this small is written in one call; a short write is a failure.
  if (written.HasError() || written.Value() != strlen(contents)) {
    fprintf(stderr, "  FAIL fs async self-test probe fixture: write failed\n");
    return false;
  }

  return true;
}

// Group A: exercises all seven fs.* async methods specified in
// FsAsync.md's Public API. The three fs.readFile cases are independent
// of each other (and of everything below), so they fire concurrently,
// same as manual-test-fs-async.js's own structure; the six Phase 7.5.4
// methods are chained through .then() since each one's outcome depends
// on the file state the previous step left behind (see
// manual-test-fs-async.js's own comment for why concurrent calls over the
// same path would be flaky here, deliberately out of FsAsync.md's
// Non-Goals scope).
static const char* kAsyncSelfTestChainScript = R"JS(
(() => {
  const record = (name, passed, message) => {
    __asyncSelfTestRecord(name, !!passed, message === undefined ? "" : String(message));
  };

  const readPath = "forge-selftest-fs-scratch/selftest-async-read.txt";
  const readContents = "phase 7.5.5 self-test";
  fs.writeFileSync(readPath, readContents);

  fs.readFile(readPath, "utf8").then(
    (text) => record("fs.readFile(path, \"utf8\") resolves with correct text",
                      text === readContents,
                      "got " + JSON.stringify(text)),
    (err) => record("fs.readFile(path, \"utf8\") resolves with correct text", false,
                     "unexpectedly rejected: " + JSON.stringify(err))
  );

  fs.readFile(readPath).then(
    (bytes) => record("fs.readFile(path) resolves with a Uint8Array of the right length",
                       bytes instanceof Uint8Array && bytes.length === readContents.length,
                       "got length " + (bytes && bytes.length)),
    (err) => record("fs.readFile(path) resolves with a Uint8Array of the right length", false,
                     "unexpectedly rejected: " + JSON.stringify(err))
  );

  fs.readFile("forge-selftest-fs-scratch/selftest-async-does-not-exist.txt").then(
    () => record("fs.readFile rejects with .code === \"NotFound\" for a missing file", false,
                  "unexpectedly resolved"),
    (err) => record("fs.readFile rejects with .code === \"NotFound\" for a missing file",
                     !!err && err.code === "NotFound",
                     "got " + JSON.stringify(err))
  );

  const miscPath = "forge-selftest-fs-scratch/selftest-async-misc.txt";
  const miscDir = "forge-selftest-fs-scratch/selftest-async-mkdir/nested";

  fs.writeFile(miscPath, "first").then(() => {
    record("fs.writeFile resolves and writes the expected content",
           fs.existsSync(miscPath) && fs.readFileSync(miscPath, "utf8") === "first");
    return fs.appendFile(miscPath, "-second");
  }).then(() => {
    record("fs.appendFile resolves and appends the expected content",
           fs.readFileSync(miscPath, "utf8") === "first-second");
    return fs.stat(miscPath);
  }).then((stats) => {
    const expectedSize = "first-second".length;
    record("fs.stat resolves with the correct size",
           !!stats && stats.size === expectedSize,
           "got " + JSON.stringify(stats));
    return fs.exists(miscPath);
  }).then((existsResult) => {
    record("fs.exists resolves true for a file that exists", existsResult === true);
    return fs.rm(miscPath);
  }).then(() => {
    record("fs.rm resolves and the file is actually gone", !fs.existsSync(miscPath));
    return fs.exists(miscPath);
  }).then((existsResult) => {
    record("fs.exists resolves false for a file that no longer exists", existsResult === false);
    return fs.mkdir(miscDir, { recursive: true });
  }).then(() => {
    // Fs.md's Non-Goals rule out isDirectory()/directory-listing, so
    // existsSync can't directly confirm a *directory* was created --
    // instead, write a real file inside the new nested directory and
    // confirm that succeeds, which is only possible if fs.mkdir
    // (recursive) actually created it.
    let placeholderWorked = false;
    try {
      fs.writeFileSync(miscDir + "/placeholder.txt", "x");
      placeholderWorked = fs.existsSync(miscDir + "/placeholder.txt");
    } catch (e) {
      placeholderWorked = false;
    }
    record("fs.mkdir(recursive) resolves and the nested directory actually exists",
           placeholderWorked);

    // fs.mkdir on an already-existing directory, non-recursive, should
    // reject with AlreadyExists -- mirrors mkdirSync's own documented
    // non-idempotent case (Phase 7.3's SelfTest_FsMkdirSyncNonRecursive).
    return fs.mkdir(miscDir).then(
      () => record(
          "fs.mkdir (non-recursive) on an existing directory rejects with AlreadyExists",
          false, "unexpectedly resolved"),
      (err) => record(
          "fs.mkdir (non-recursive) on an existing directory rejects with AlreadyExists",
          !!err && err.code === "AlreadyExists",
          "got " + JSON.stringify(err))
    );
  }).then(() => {
    record("fs.* chained misc sequence ran to completion without an uncaught rejection", true);
  }).catch((err) => {
    record("fs.* chained misc sequence ran to completion without an uncaught rejection",
           false, "uncaught rejection: " + JSON.stringify(err));
  });
})();
)JS";

// Group B: the Runtime::run() event-loop-lifetime isolation probe. This
// script's ONLY statement, once its body finishes running, is a single
// fs.readFile(...).then(...) call -- no setTimeout/setInterval anywhere,
// nothing else queued. This is the direct, isolated regression test for
// the Phase 7.5.2 pendingAsyncOps_ fix: without it, Runtime::run() would
// see an empty job queue and an empty IoLoop (no timers pending) and
// return immediately, and this .then() callback would never fire -- so
// g_asyncSelfTestResults would still be empty by the time
// RunFsAsyncSmokeTests inspects it below. FsAsync.md's Design Goals
// call this out explicitly as a required case, not just a byproduct of
// the Group A chain above (which always has other pending work
// alongside each individual async call, and so would not by itself catch
// a regression here).
static const char* kAsyncSelfTestLifetimeProbeScript = R"JS(
(() => {
  const record = (name, passed, message) => {
    __asyncSelfTestRecord(name, !!passed, message === undefined ? "" : String(message));
  };

  const probePath = "forge-selftest-fs-scratch/selftest-async-lifetime-probe.txt";
  fs.readFile(probePath, "utf8").then(
    (text) => record("Runtime::run() waits for a lone in-flight fs.readFile (no timers)",
                      text === "lifetime-probe",
                      "got " + JSON.stringify(text)),
    (err) => record("Runtime::run() waits for a lone in-flight fs.readFile (no timers)", false,
                     "unexpectedly rejected: " + JSON.stringify(err))
  );
})();
)JS";

// Runs both groups above, printing each recorded case's PASS/FAIL with
// the same "[self-test] %-40s %s\n" convention every other suite in this
// file uses, and returns true only if every recorded case passed *and*
// both scripts actually produced the number of results expected of them
// (an uncaught exception during Evaluate(), or a chain that silently
// stops partway through without ever reaching its own completion
// record, would otherwise look identical to "zero failures" if this
// function only checked the recorded cases' own `passed` fields).
static bool RunFsAsyncSmokeTests(JSContext* cx, Runtime& runtime) {
  if (!SelfTest_FsEnsureScratchDir()) {
    printf("[self-test] %-40s %s\n", "fs async self-test scratch dir", "FAIL");
    return false;
  }

  if (!SelfTest_FsAsyncEnsureProbeFixture()) {
    printf("[self-test] %-40s %s\n", "fs async self-test probe fixture", "FAIL");
    return false;
  }

  JS::RootedObject global(cx, JS::CurrentGlobalOrNull(cx));

  if (!global || !JS_DefineFunction(cx, global, "__asyncSelfTestRecord",
                                     AsyncSelfTestRecord, 3, 0)) {
    printf("[self-test] %-40s %s\n", "fs async self-test setup", "FAIL");
    return false;
  }

  bool allOk = true;

  // --- Group A: the full chained sequence across all seven methods ---
  {
    forge::core::Vector<AsyncSelfTestResult> results;
    g_asyncSelfTestResults = &results;

    JS::RootedValue rval(cx);
    const bool evaluated = EvaluateExpression(cx, kAsyncSelfTestChainScript, &rval);

    if (!evaluated) {
      ReportPendingException(cx, "fs async self-test (chained sequence)");
      allOk = false;
    } else {
      runtime.run();
    }

    for (forge::core::Size i = 0; i < results.Size(); ++i) {
      const AsyncSelfTestResult& r = results[i];
      printf("[self-test] %-40s %s\n", r.name.CStr(), r.passed ? "PASS" : "FAIL");
      if (!r.passed && r.message.Size() > 0) {
        fprintf(stderr, "  detail: %s\n", r.message.CStr());
      }
      allOk = allOk && r.passed;
    }

    // Expect exactly 12 recorded cases (3 concurrent readFile cases + 9
    // from the chained misc sequence, including its own completion
    // marker) -- a different count means the chain didn't run the way
    // this test expects, independent of whether any individual recorded
    // case passed.
    if (evaluated && results.Size() != 12) {
      printf("[self-test] %-40s %s (expected 12 results, got %llu)\n",
             "fs async self-test (chained sequence) produced all expected results",
             "FAIL", static_cast<unsigned long long>(results.Size()));
      allOk = false;
    }

    g_asyncSelfTestResults = nullptr;
  }

  // --- Group B: Runtime::run() event-loop-lifetime isolation probe ---
  {
    forge::core::Vector<AsyncSelfTestResult> results;
    g_asyncSelfTestResults = &results;

    JS::RootedValue rval(cx);
    const bool evaluated = EvaluateExpression(cx, kAsyncSelfTestLifetimeProbeScript, &rval);

    if (!evaluated) {
      ReportPendingException(cx, "fs async self-test (lifetime probe)");
      allOk = false;
    } else {
      runtime.run();
    }

    const bool probeRan = evaluated && results.Size() == 1 && results[0].passed;
    printf("[self-test] %-40s %s\n",
           "Runtime::run() waits for lone in-flight fs.readFile (no timers)",
           probeRan ? "PASS" : "FAIL");

    if (!probeRan && evaluated && !results.Empty() && results[0].message.Size() > 0) {
      fprintf(stderr, "  detail: %s\n", results[0].message.CStr());
    }

    allOk = allOk && probeRan;
    g_asyncSelfTestResults = nullptr;
  }

  return allOk;
}

//==============================================================================
// Phase 8 self-tests: value formatting (runtime/Inspect.h), console and the
// Forge namespace. Output that only shows up on a real console or in a
// separate process (console.log text, Forge.exit codes, Ctrl+C) is covered
// by tests\run-runtime-tests.ps1 instead.
//==============================================================================

struct InspectCase {
  const char* expression;
  const char* expected;
};

static const InspectCase kInspectCases[] = {
    {"({a: 1, b: 'x'})", "{ a: 1, b: 'x' }"},
    {"({})", "{}"},
    {"[1, 2, 3]", "[ 1, 2, 3 ]"},
    {"[]", "[]"},
    {"[1, , 3]", "[ 1, <1 empty item>, 3 ]"},
    {"'top level'", "top level"},
    {"[\"it's\"]", "[ \"it's\" ]"},
    {"['line\\nbreak']", "[ 'line\\nbreak' ]"},
    {"['\\u00e9']", "[ '\xc3\xa9' ]"},
    {"-0", "-0"},
    {"1.5", "1.5"},
    {"10n", "10n"},
    {"Symbol('s')", "Symbol(s)"},
    {"null", "null"},
    {"undefined", "undefined"},
    {"new Map([['k', 1]])", "Map(1) { 'k' => 1 }"},
    {"new Set([1, 2])", "Set(2) { 1, 2 }"},
    {"(function foo() {})", "[Function: foo]"},
    {"[() => {}]", "[ [Function (anonymous)] ]"},
    {"new Date(0)", "1970-01-01T00:00:00.000Z"},
    {"new Date(NaN)", "Invalid Date"},
    {"/a+b/gi", "/a+b/gi"},
    {"new Uint8Array([1, 2])", "Uint8Array(2) [ 1, 2 ]"},
    {"(() => { const o = {}; o.self = o; return o; })()", "{ self: [Circular] }"},
    {"({a: {b: {c: {d: 1}}}})", "{ a: { b: { c: [Object] } } }"},
    {"(() => { class Foo { constructor() { this.x = 1; } } return new Foo(); })()",
     "Foo { x: 1 }"},
    {"Object.create(null)", "[Object: null prototype] {}"},
    {"({'a-b': 1, [Symbol('k')]: 2})", "{ 'a-b': 1, [Symbol(k)]: 2 }"},
    {"Promise.resolve(1)", "Promise { 1 }"},
    {"[new TypeError('boom')]", "[ [TypeError: boom] ]"},
    {"new ArrayBuffer(4)", "ArrayBuffer { byteLength: 4 }"},
    // Inspection must never run script code:
    {"({ get g() { throw new Error('getter ran'); } })", "{ g: [Getter] }"},
    {"new Proxy({}, { ownKeys() { throw new Error('trap ran'); },"
     " getPrototypeOf() { throw new Error('trap ran'); } })",
     "[Proxy]"},
    {"Object.create(Object.defineProperty({}, 'constructor',"
     " { get() { throw new Error('getter ran'); } }))",
     "{}"},
};

static bool SelfTest_InspectFormats(JSContext* cx) {
  bool allOk = true;

  for (const InspectCase& c : kInspectCases) {
    JS::RootedValue value(cx);

    if (!EvaluateExpression(cx, c.expression, &value)) {
      fprintf(stderr, "  FAIL inspect(%s): evaluating threw\n", c.expression);
      ReportPendingException(cx, "inspect self-test");
      allOk = false;
      continue;
    }

    forge::core::String text;

    if (!forge::runtime::AppendInspected(cx, value, text)) {
      fprintf(stderr, "  FAIL inspect(%s): formatting failed\n", c.expression);
      ReportPendingException(cx, "inspect self-test");
      allOk = false;
      continue;
    }

    if (text.View() != forge::core::StringView(c.expected)) {
      fprintf(stderr, "  FAIL inspect(%s):\n    got      <%s>\n    expected <%s>\n", c.expression,
              text.CStr(), c.expected);
      allOk = false;
    }
  }

  return allOk;
}

static bool SelfTest_ForgeNamespaceShape(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Forge namespace shape",
      "typeof Forge === 'object' && Object.isFrozen(Forge) && Object.isFrozen(Forge.env) &&"
      " Object.isFrozen(Forge.stdout) && Object.isFrozen(Forge.stderr) &&"
      " Array.isArray(Forge.args) && Object.isFrozen(Forge.args) &&"
      " Forge.version === '0.1.0' && Forge.platform === 'windows' &&"
      " typeof Forge.exit === 'function' && typeof console.log === 'function' &&"
      " typeof console.timeEnd === 'function' && !('process' in globalThis) ? 'ok' : 'bad'");
}

// Runs under the self-test policy: PATH and kSelfTestUnsetEnv are granted,
// nothing else (Phase 8.2).
static bool SelfTest_ForgeEnv(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Forge.env",
      "(() => {"
      "  if (!Forge.env.has('PATH') || typeof Forge.env.get('PATH') !== 'string') return 'PATH';"
      "  if (typeof Forge.env.get('path') !== 'string') return 'case-insensitive name';"
      "  if (Forge.env.get('FORGE_SELF_TEST_UNSET_8f2c') !== undefined) return 'unset';"
      "  for (const bad of ['', 'A=B', 'A\\0B', 5]) {"
      "    try { Forge.env.get(bad); return 'no throw: ' + String(bad); }"
      "    catch (e) { if (!(e instanceof TypeError)) return String(e); }"
      "  }"
      "  return 'ok';"
      "})()");
}

static bool SelfTest_KavachEnvDenied(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Kavach: env not granted",
      "(() => {"
      "  try { Forge.env.get('USERNAME'); return 'get not denied'; }"
      "  catch (e) {"
      "    if (e.code !== 'PermissionDenied' || e.permission !== 'env' ||"
      "        e.variable !== 'USERNAME' || e.op !== 'Forge.env.get') return 'get: ' + e;"
      "    if (!e.message.includes('--allow-env=USERNAME')) return 'get message: ' + e.message;"
      "  }"
      "  try { Forge.env.has('TEMP'); return 'has not denied'; }"
      "  catch (e) { if (e.code !== 'PermissionDenied') return 'has: ' + e; }"
      "  try { Forge.env.toObject(); return 'toObject not denied'; }"
      "  catch (e) {"
      "    if (e.code !== 'PermissionDenied' || !e.message.includes('--allow-env'))"
      "      return 'toObject: ' + e;"
      "  }"
      "  return 'ok';"
      "})()");
}

// Phase 8.2: the filesystem natives under the self-test policy, which
// grants read and write only inside the scratch folder.
static bool SelfTest_KavachFsDenied(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Kavach: fs outside the grant",
      "(() => {"
      "  const denied = (fn, permission) => {"
      "    try { fn(); return 'not denied: ' + fn; }"
      "    catch (e) {"
      "      if (e.code !== 'PermissionDenied') return 'wrong code ' + e.code + ': ' + e.message;"
      "      if (permission && e.permission !== permission) return 'permission ' + e.permission;"
      "      if (typeof e.path !== 'string' || typeof e.op !== 'string') return 'fields';"
      "      return null;"
      "    }"
      "  };"
      "  const checks = ["
      "    denied(() => fs.readFileSync('forge-selftest-outside.txt'), 'read'),"
      "    denied(() => fs.writeFileSync('forge-selftest-outside.txt', 'x'), 'write'),"
      "    denied(() => fs.existsSync('forge-selftest-fs-scratch/../outside.txt'), 'read'),"
      "    denied(() => fs.statSync('forge-selftest-fs-scratch/../../x'), 'read'),"
      "    denied(() => fs.mkdirSync('forge-selftest-fs-scratchy'), 'write'),"
      "    denied(() => fs.rmSync('C:\\\\Windows\\\\win.ini'), 'write'),"
      "  ];"
      "  const bad = checks.find((c) => c !== null);"
      "  if (bad) return bad;"
      "  try { fs.readFileSync('forge-selftest-outside.txt'); }"
      "  catch (e) {"
      "    if (!e.message.includes('--allow-read=')) return 'message: ' + e.message;"
      "  }"
      "  const pending = fs.readFile('forge-selftest-outside.txt');"
      "  if (!(pending instanceof Promise)) return 'async refusal is not a Promise';"
      "  pending.catch(() => {});"
      "  return 'ok';"
      "})()");
}

// Phase 8.3: the new filesystem functions, in the scratch folder.
static bool SelfTest_FsPhase83Apis(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "fs: readdir/rename/copyFile/lstat/realpath/rm",
      "(() => {"
      "  const d = 'forge-selftest-fs-scratch/v83';"
      "  if (fs.existsSync(d)) fs.rmSync(d, { recursive: true });"
      "  fs.mkdirSync(d + '/a/b', { recursive: true });"
      "  fs.mkdirSync(d + '/a/b', { recursive: true });"
      "  fs.writeFileSync(d + '/a/x.txt', 'hello');"
      "  fs.copyFileSync(d + '/a/x.txt', d + '/a/y.txt');"
      "  if (fs.readFileSync(d + '/a/y.txt', 'utf8') !== 'hello') return 'copy';"
      "  fs.writeFileSync(d + '/a/y.txt', 'replaced');"
      "  if (fs.readFileSync(d + '/a/x.txt', 'utf-8') !== 'hello') return 'copy is not independent';"
      "  fs.renameSync(d + '/a/y.txt', d + '/a/b/z.txt');"
      "  if (fs.existsSync(d + '/a/y.txt') || !fs.existsSync(d + '/a/b/z.txt')) return 'rename';"
      "  const names = fs.readdirSync(d + '/a').sort();"
      "  if (names.join() !== 'b,x.txt') return 'readdir ' + names;"
      "  const typed = fs.readdirSync(d + '/a', { withFileTypes: true }).find((e) => e.name === 'b');"
      "  if (!typed || typed.type !== 'directory') return 'withFileTypes';"
      "  const st = fs.statSync(d + '/a/x.txt');"
      "  if (!st.isFile || st.isDirectory || st.size !== 5 || st.type !== 'file' ||"
      "      st.nlink !== 1 || !(st.mtimeMs > 0) || !(st.birthtimeMs > 0)) return 'stat';"
      "  if (!fs.statSync(d + '/a').isDirectory) return 'stat dir';"
      "  if (!fs.lstatSync(d + '/a/x.txt').isFile) return 'lstat';"
      "  const real = fs.realpathSync(d + '/a/./b/../x.txt');"
      "  if (!real.endsWith('\\\\v83\\\\a\\\\x.txt')) return 'realpath ' + real;"
      "  try { fs.rmSync(d + '/a'); return 'rm of a folder without recursive'; }"
      "  catch (e) { if (e.code !== 'InvalidOperation') return 'rm code ' + e.code; }"
      "  fs.rmSync(d, { recursive: true });"
      "  if (fs.existsSync(d)) return 'rm recursive';"
      "  fs.writeFileSync('forge-selftest-fs-scratch/r.txt', 'x');"
      "  try { fs.renameSync('forge-selftest-fs-scratch/r.txt', 'forge-selftest-out.txt');"
      "        return 'rename out of the grant'; }"
      "  catch (e) { if (e.code !== 'PermissionDenied') return 'rename code ' + e.code; }"
      "  try { fs.copyFileSync('forge-selftest-fs-scratch/r.txt', 'forge-selftest-out.txt');"
      "        return 'copy out of the grant'; }"
      "  catch (e) {"
      "    if (e.code !== 'PermissionDenied' || e.permission !== 'write')"
      "      return 'copy refusal ' + e.code + ' ' + e.permission;"
      "  }"
      "  fs.rmSync('forge-selftest-fs-scratch/r.txt');"
      "  return 'ok';"
      "})()");
}

// Phase 8.4 (R24): options are read from own data properties only, so a
// polluted Object.prototype cannot widen an operation, and reading them
// never calls a getter or a proxy trap.
static bool SelfTest_FsOptionsOwnPropertiesOnly(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "fs: options ignore Object.prototype, getters and proxies",
      "(() => {"
      "  const d = 'forge-selftest-fs-scratch/v84';"
      "  if (fs.existsSync(d)) fs.rmSync(d, { recursive: true });"
      "  fs.mkdirSync(d + '/inner', { recursive: true });"
      "  fs.writeFileSync(d + '/inner/keep.txt', 'k');"
      "  let result = 'ok';"
      "  Object.prototype.recursive = true;"
      "  Object.prototype.withFileTypes = true;"
      "  try {"
      "    try { fs.rmSync(d, {}); result = 'inherited recursive was used'; }"
      "    catch (e) { if (e.code !== 'InvalidOperation') result = 'rm code ' + e.code; }"
      "    if (!fs.existsSync(d + '/inner/keep.txt')) result = 'folder was deleted';"
      "    const names = fs.readdirSync(d, {});"
      "    if (typeof names[0] !== 'string') result = 'inherited withFileTypes was used';"
      "  } finally {"
      "    delete Object.prototype.recursive;"
      "    delete Object.prototype.withFileTypes;"
      "  }"
      "  if (result !== 'ok') return result;"
      "  let called = false;"
      "  const getter = { get recursive() { called = true; return true; } };"
      "  try { fs.rmSync(d, getter); return 'getter options accepted'; }"
      "  catch (e) { if (e.code !== 'InvalidArgument') return 'getter code ' + e.code; }"
      "  if (called) return 'getter was called';"
      "  const proxy = new Proxy({ recursive: true }, {"
      "    getOwnPropertyDescriptor() { called = true; return undefined; },"
      "    get() { called = true; return true; } });"
      "  try { fs.rmSync(d, proxy); return 'proxy options accepted'; }"
      "  catch (e) { if (e.code !== 'InvalidArgument') return 'proxy code ' + e.code; }"
      "  if (called) return 'proxy trap was called';"
      "  fs.rmSync(d, { recursive: true });"
      "  if (fs.existsSync(d)) return 'own recursive ignored';"
      "  return 'ok';"
      "})()");
}

// Phase 8.4 (R24): the fields of a thrown error (code, path, op, ...) are
// defined on it, so setters placed on the prototypes never run.
static bool SelfTest_ErrorFieldsNoSetters(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "errors: fields are defined, prototype setters never run",
      "(() => {"
      "  const names = ['code', 'syscall', 'path', 'op', 'permission', 'nativeCode'];"
      "  let called = '';"
      "  for (const n of names) {"
      "    Object.defineProperty(Error.prototype, n, { configurable: true,"
      "      get() { return 'inherited'; }, set(v) { called += n + ' '; } });"
      "  }"
      "  let result = 'ok';"
      "  try {"
      "    try { fs.readFileSync('forge-selftest-fs-scratch/does-not-exist.txt');"
      "          result = 'read of a missing file'; }"
      "    catch (e) {"
      "      if (e.code !== 'NotFound' || !Object.hasOwn(e, 'code')) result = 'missing code ' + e.code;"
      "    }"
      "    try { fs.readFileSync('forge-selftest-not-granted.txt'); result = 'not refused'; }"
      "    catch (e) {"
      "      if (e.code !== 'PermissionDenied' || e.permission !== 'read' ||"
      "          e.op !== 'fs.readFileSync') result = 'denial fields ' + e.code + ' ' + e.op;"
      "    }"
      "  } finally {"
      "    for (const n of names) delete Error.prototype[n];"
      "  }"
      "  if (called) return 'setter ran: ' + called;"
      "  return result;"
      "})()");
}

static bool SelfTest_KavachProtectedPaths(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Kavach: protected paths (R13)",
      "(() => {"
      "  for (const p of ['forge-selftest-fs-scratch/.git/config',"
      "                   'forge-selftest-fs-scratch/.GIT',"
      "                   'forge-selftest-fs-scratch/sub/forge.json',"
      "                   'forge-selftest-fs-scratch/forge.lock']) {"
      "    try { fs.writeFileSync(p, 'x'); return 'not denied: ' + p; }"
      "    catch (e) {"
      "      if (e.code !== 'PermissionDenied' || !e.message.includes('protected'))"
      "        return p + ': ' + e.message;"
      "    }"
      "  }"
      "  return 'ok';"
      "})()");
}

static bool SelfTest_KavachInvalidPaths(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Kavach: ambiguous paths refused",
      "(() => {"
      "  for (const p of ['forge-selftest-fs-scratch/a:stream',"
      "                   'forge-selftest-fs-scratch/file.txt::$DATA',"
      "                   'forge-selftest-fs-scratch/con',"
      "                   'forge-selftest-fs-scratch/NUL.txt',"
      "                   'forge-selftest-fs-scratch/trailing.',"
      "                   'forge-selftest-fs-scratch/trailing ',"
      "                   'forge-selftest-fs-scratch/MISSIN~1',"
      "                   'C:relative',"
      "                   '\\\\\\\\?\\\\C:\\\\Windows',"
      "                   '\\\\\\\\.\\\\PhysicalDrive0',"
      "                   'forge-selftest-fs-scratch/a*b', '']) {"
      "    try { fs.readFileSync(p); return 'accepted: ' + JSON.stringify(p); }"
      "    catch (e) {"
      "      if (e.code !== 'InvalidArgument') return JSON.stringify(p) + ': ' + e.message;"
      "    }"
      "  }"
      "  return 'ok';"
      "})()");
}

// R3: only strings are paths. An object's toString must never run.
static bool SelfTest_KavachPathTypes(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Kavach: only strings are paths",
      "(() => {"
      "  let called = false;"
      "  const sneaky = { toString() { called = true; return 'forge-selftest-fs-scratch/x'; } };"
      "  for (const p of [sneaky, new Uint8Array([65]), 42, undefined, null, Symbol('p')]) {"
      "    try { fs.existsSync(p); return 'accepted ' + typeof p; }"
      "    catch (e) {"
      "      if (!(e instanceof TypeError) || e.code !== 'InvalidArgument') return String(e);"
      "    }"
      "  }"
      "  return called ? 'toString ran' : 'ok';"
      "})()");
}

// Names of the global object's properties right after the standard
// classes were set up, before Forge added its own (Phase 8.2, R2 check).
static forge::core::Vector<forge::core::String>* g_standardGlobalNames = nullptr;

// Recursively visits what Forge put on the global. Every function or
// accessor found must have a row in kavach/Ops.h.
static bool WalkHostObject(JSContext* cx, JS::HandleObject obj, const forge::core::String& prefix,
                           bool* seen, int depth) {
  bool ok = true;
  JS::RootedIdVector ids(cx);

  if (!js::GetPropertyKeys(cx, obj, JSITER_OWNONLY | JSITER_HIDDEN | JSITER_SYMBOLS, &ids)) {
    JS_ClearPendingException(cx);
    return false;
  }

  JS::RootedId id(cx);

  for (size_t i = 0; i < ids.length(); ++i) {
    id = ids[i];

    if (!id.isString()) {
      continue;
    }

    forge::core::String name;

    if (!forge::runtime::AppendStringUtf8(cx, id.toString(), name)) {
      JS_ClearPendingException(cx);
      return false;
    }

    forge::core::String path;
    path.Append(prefix.View()).Ignore();

    if (!prefix.Empty()) {
      path.Append('.').Ignore();
    }

    path.Append(name.View()).Ignore();

    JS::Rooted<mozilla::Maybe<JS::PropertyDescriptor>> desc(cx);

    if (!JS_GetOwnPropertyDescriptorById(cx, obj, id, &desc) || desc.isNothing()) {
      JS_ClearPendingException(cx);
      continue;
    }

    bool isFunction = desc->isAccessorDescriptor();
    JS::RootedObject child(cx);

    if (!isFunction && desc->value().isObject()) {
      child = &desc->value().toObject();
      isFunction = JS::IsCallable(child);
    }

    if (isFunction) {
      const forge::kavach::Op op = forge::kavach::FindOp(path.Data(), path.Size());

      if (op == forge::kavach::Op::Count) {
        fprintf(stderr, "  FAIL op table: %s is reachable from JavaScript but has no row in "
                        "kavach/Ops.h\n", path.CStr());
        ok = false;
      } else {
        seen[static_cast<size_t>(op)] = true;
      }

      continue;
    }

    bool isArray = false;

    if (child && depth < 4 && JS::IsArrayObject(cx, child, &isArray) && !isArray) {
      ok = WalkHostObject(cx, child, path, seen, depth + 1) && ok;
    }

    JS_ClearPendingException(cx);
  }

  return ok;
}

static bool SelfTest_OpTableCoversNatives(JSContext* cx) {
  JS::RootedObject global(cx, JS::CurrentGlobalOrNull(cx));

  if (!global || !g_standardGlobalNames) {
    fprintf(stderr, "  FAIL op table: no global snapshot\n");
    return false;
  }

  bool seen[forge::kavach::kOpCount] = {};
  bool ok = true;
  JS::RootedIdVector ids(cx);

  if (!js::GetPropertyKeys(cx, global, JSITER_OWNONLY | JSITER_HIDDEN, &ids)) {
    JS_ClearPendingException(cx);
    return false;
  }

  JS::RootedId id(cx);

  for (size_t i = 0; i < ids.length(); ++i) {
    id = ids[i];

    if (!id.isString()) {
      continue;
    }

    forge::core::String name;

    if (!forge::runtime::AppendStringUtf8(cx, id.toString(), name)) {
      JS_ClearPendingException(cx);
      return false;
    }

    bool standard = JS_IdToProtoKey(cx, id) != JSProto_Null;

    for (forge::core::Size j = 0; j < g_standardGlobalNames->Size() && !standard; ++j) {
      standard = (*g_standardGlobalNames)[j].View() == name.View();
    }

    if (standard) {
      continue;
    }

    // Something Forge added: walk it as a root. Phase 10.2: the whole
    // descriptor is copied, so an accessor on the global (self, navigator,
    // onerror, ...) is checked as one (a data-only copy turned it into
    // undefined, and its row looked unreachable).
    JS::RootedObject holder(cx, JS_NewPlainObject(cx));
    JS::Rooted<mozilla::Maybe<JS::PropertyDescriptor>> desc(cx);
    bool found = holder && JS_GetOwnPropertyDescriptorById(cx, global, id, &desc) && desc.isSome();

    if (found) {
      JS::Rooted<JS::PropertyDescriptor> copy(cx, *desc);
      copy.setConfigurable(true);
      found = JS_DefinePropertyById(cx, holder, id, copy);
    }

    if (!found) {
      JS_ClearPendingException(cx);
      fprintf(stderr, "  FAIL op table: could not inspect global %s\n", name.CStr());
      ok = false;
      continue;
    }

    forge::core::String noPrefix;
    ok = WalkHostObject(cx, holder, noPrefix, seen, 0) && ok;
  }

  // Phase 9.1: rows for syntax (`import`, `import.meta.resolve`) are not on
  // the global; the module runtime tests exercise them.
  for (size_t i = 0; i < forge::kavach::kOpCount; ++i) {
    const char* rowName = forge::kavach::GetOpInfo(static_cast<forge::kavach::Op>(i)).name;

    if (strncmp(rowName, "import", 6) == 0) {
      seen[i] = true;
    }
  }

  for (size_t i = 0; i < forge::kavach::kOpCount; ++i) {
    if (!seen[i]) {
      fprintf(stderr, "  FAIL op table: row %s has no function reachable from JavaScript\n",
              forge::kavach::GetOpInfo(static_cast<forge::kavach::Op>(i)).name);
      ok = false;
    }
  }

  return ok;
}

static bool SelfTest_ForgeExitCode(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Forge.exitCode",
      "(() => {"
      "  Forge.exitCode = 3;"
      "  const read = Forge.exitCode;"
      "  Forge.exitCode = 0;"
      "  if (read !== 3) return 'read ' + read;"
      "  for (const bad of [256, -1, 1.5, NaN]) {"
      "    try { Forge.exitCode = bad; return 'no throw: ' + bad; }"
      "    catch (e) { if (!(e instanceof RangeError)) return String(e); }"
      "  }"
      "  try { Forge.exit('1'); return 'exit did not throw'; }"
      "  catch (e) { if (!(e instanceof TypeError)) return String(e); }"
      "  return Forge.exitCode === 0 ? 'ok' : 'changed';"
      "})()");
}

static bool SelfTest_ForgeStdStreams(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Forge.stdout / Forge.stderr",
      "(() => {"
      "  if (Forge.stdout.write('') !== 0) return 'empty string';"
      "  if (Forge.stderr.write(new Uint8Array(0)) !== 0) return 'empty bytes';"
      "  if (typeof Forge.stdout.isTerminal() !== 'boolean') return 'isTerminal';"
      "  try { Forge.stdout.write(42); return 'no throw'; }"
      "  catch (e) { if (!(e instanceof TypeError)) return String(e); }"
      "  return 'ok';"
      "})()");
}

static bool SelfTest_ForgeSignalListeners(JSContext* cx) {
  return ExpectScriptReturnsOk(
      cx, "Forge.addSignalListener",
      "(() => {"
      "  const f = () => {};"
      "  Forge.addSignalListener('SIGINT', f);"
      "  Forge.addSignalListener('SIGINT', f);"
      "  Forge.removeSignalListener('SIGINT', f);"
      "  Forge.removeSignalListener('SIGBREAK', f);"
      "  for (const [name, fn] of [['SIGTERM', f], ['SIGINT', 1], [1, f]]) {"
      "    try { Forge.addSignalListener(name, fn); return 'no throw: ' + String(name); }"
      "    catch (e) { if (!(e instanceof TypeError)) return String(e); }"
      "  }"
      "  return 'ok';"
      "})()");
}

static bool RunConsoleAndForgeSmokeTests(JSContext* cx) {
  struct Case {
    const char* name;
    bool (*fn)(JSContext*);
  };

  const Case cases[] = {
      {"inspect: value formatting", SelfTest_InspectFormats},
      {"Forge namespace shape", SelfTest_ForgeNamespaceShape},
      {"Forge.env", SelfTest_ForgeEnv},
      {"Kavach: env not granted", SelfTest_KavachEnvDenied},
      {"Kavach: fs outside the grant", SelfTest_KavachFsDenied},
      {"Kavach: protected paths (R13)", SelfTest_KavachProtectedPaths},
      {"Kavach: ambiguous paths refused", SelfTest_KavachInvalidPaths},
      {"Kavach: only strings are paths", SelfTest_KavachPathTypes},
      {"fs: readdir/rename/copyFile/lstat/realpath/rm", SelfTest_FsPhase83Apis},
      {"fs: options ignore Object.prototype, getters and proxies",
       SelfTest_FsOptionsOwnPropertiesOnly},
      {"errors: fields are defined, prototype setters never run",
       SelfTest_ErrorFieldsNoSetters},
      {"Forge.exitCode / Forge.exit checks", SelfTest_ForgeExitCode},
      {"Forge.stdout / Forge.stderr", SelfTest_ForgeStdStreams},
      {"Forge signal listeners", SelfTest_ForgeSignalListeners},
  };

  bool allOk = true;

  for (const Case& c : cases) {
    const bool ok = c.fn(cx);
    printf("[self-test] %-40s %s\n", c.name, ok ? "PASS" : "FAIL");
    allOk = allOk && ok;
  }

  return allOk;
}

//==============================================================================
// Compartments (Phase 9.3)
//
// runtime/Compartments.cpp creates one global per dependency compartment.
// It must be the same kind of global as the program's (same class, same
// realm options, the same Runtime pointer for timers), and it gets only the
// natives that hold no authority.
//==============================================================================

// The realm options of every Forge global. The program's and each
// dependency compartment's must match, so their intrinsics line up.
static void SetForgeRealmOptions(JS::RealmOptions& options) {
  // Phase 7.9: SharedArrayBuffer (and Atomics on shared memory) is OFF.
  // Shared memory plus a fine timer is a Spectre-class side channel
  // (study 15); browsers only allow it in cross-origin-isolated pages.
  // It will come back behind an explicit permission later.
  options.creationOptions().setSharedMemoryAndAtomicsEnabled(false);
}

static JSObject* NewDependencyGlobal(JSContext* cx, JS::HandleObject sameZoneAs) {
  JS::RealmOptions options;
  SetForgeRealmOptions(options);
  // A compartment of its own (so everything that crosses goes through the
  // wrapper policy) in the program's zone (cheap cross-compartment calls).
  options.creationOptions().setNewCompartmentInExistingZone(sameZoneAs);

  JS::RootedObject global(
      cx, JS_NewGlobalObject(cx, &globalClass, nullptr, JS::FireOnNewGlobalHook, options));

  if (!global) {
    return nullptr;
  }

  JS::SetReservedSlot(global, RuntimeSlot, JS::GetReservedSlot(sameZoneAs, RuntimeSlot));
  return global;
}

// What a dependency compartment gets: console, timers and queueMicrotask.
// No fs, no Forge namespace, no print (D25: a pure package holds no
// authority). Timers run and are cancelled per realm (JsTimer::realm).
static bool DefineDependencyGlobals(JSContext* cx, JS::HandleObject global) {
  return JS_DefineFunction(cx, global, "setTimeout", SetTimeout, 2, 0) &&
         JS_DefineFunction(cx, global, "setInterval", SetInterval, 2, 0) &&
         JS_DefineFunction(cx, global, "clearTimeout", ClearTimeout, 1, 0) &&
         JS_DefineFunction(cx, global, "clearInterval", ClearTimeout, 1, 0) &&
         JS_DefineFunction(cx, global, "queueMicrotask", QueueMicrotask, 1, 0) &&
         forge::runtime::DefineConsole(cx, global);
}

// Phase 9.4: what a permission-holding package gets on top of the above:
// fs and a Forge namespace with only env, version and platform (no exit,
// exitCode, args, signal listeners or stdout/stderr). Every native acts
// with the policy of this realm (forge::runtime::CurrentPolicy).
static bool DefinePackageGlobals(JSContext* cx, JS::HandleObject global) {
  if (!DefineDependencyGlobals(cx, global) || !forge::runtime::DefineFs(cx, global)) {
    return false;
  }

  JS::RootedObject forge(cx, JS_NewPlainObject(cx));
  JS::RootedString version(cx, JS_NewStringCopyZ(cx, kForgeVersion));
  JS::RootedString platform(cx, JS_NewStringCopyZ(cx, "windows"));
  const unsigned constant = JSPROP_ENUMERATE | JSPROP_READONLY | JSPROP_PERMANENT;

  return forge && version && platform &&
         DefineFrozenSubObject(cx, forge, "env", kForgeEnvMethods) &&
         JS_DefineProperty(cx, forge, "version", version, constant) &&
         JS_DefineProperty(cx, forge, "platform", platform, constant) &&
         JS_DefineProperty(cx, global, "Forge", forge, 0);
}

static void PrintUsage() {
  printf("Forge JavaScript Runtime\n\n");
  printf("Usage:\n");
  printf("  forge [options] <file.js> [args...]   Run a JavaScript file; args go to Forge.args\n");
  printf("  forge --self-test           Run the built-in self-tests\n");
  printf("  forge --version             Show runtime version\n");
  printf("  forge --help                Show this help\n\n");
  printf("Options:\n");
  printf("  --disallow-code-generation-from-strings   Make eval() and new Function() throw\n");
  printf("  --disallow-wasm                           Make WebAssembly compilation throw\n");
  printf("  --async-stacks                            Capture async stack traces (slower)\n");
  printf("  --frozen-intrinsics                       Freeze the program's built-in objects too\n");
  printf("  --max-heap-mb=N                           Cap the JS heap at N MB (default: no cap)\n\n");
  printf("Permissions (Kavach). Nothing outside the process is allowed unless granted:\n");
  printf("  --allow-read=<path>     Read files and folders under <path> (repeat for more)\n");
  printf("  --allow-write=<path>    Create, change and delete under <path> (repeat for more)\n");
  printf("  --allow-env=<A,B,...>   Read these environment variables\n");
  printf("  --allow-env             Read every environment variable\n");
  printf("  --audit-log=<file>      Append every permission decision to <file> (JSON lines)\n");
  printf("A drive root, a network share root or your whole home folder cannot be granted.\n");
  printf(".git folders, forge.json, forge.lock, the audit log and Forge's install folder\n");
  printf("are protected: no grant covers them.\n");
}

// Phase 8: stops the signal thread from touching the context or the event
// loop. Safe to call more than once; must run before JS_DestroyContext.
static void StopSignalHandling() {
  forge::core::platform::RemoveConsoleSignalHandler();
  forge::core::LockGuard<forge::core::Mutex> lock(g_signalMutex);
  g_signalCx = nullptr;
  g_signalLoop = nullptr;
}

struct SignalHandlingScope {
  ~SignalHandlingScope() { StopSignalHandling(); }
};

// argv is UTF-8 (see wmain below).
static int ForgeMain(int argc, char* argv[]) {
  // Phase 7.9 (R22): before anything can load a DLL.
  forge::core::platform::HardenProcess();

  // Runtime options come before the command or script name (Phase 7.9).
  // Phase 8.2: permission options build the Kavach policy.
  forge::kavach::PolicyOptions policy;
  bool hasPermissionOptions = false;
  bool asyncStacks = false;
  bool frozenIntrinsics = false;  // Phase 9.3
  uint32_t maxHeapBytes = 0xffffffff;  // JSGC_MAX_BYTES default: no cap
  int argIndex = 1;

  for (; argIndex < argc; ++argIndex) {
    const char* arg = argv[argIndex];

    if (strcmp(arg, "--disallow-code-generation-from-strings") == 0) {
      g_codeGenPolicy.allowStrings = false;
    } else if (strcmp(arg, "--disallow-wasm") == 0) {
      g_codeGenPolicy.allowWasm = false;
    } else if (strcmp(arg, "--async-stacks") == 0) {
      asyncStacks = true;
    } else if (strcmp(arg, "--frozen-intrinsics") == 0) {
      frozenIntrinsics = true;
    } else if (strncmp(arg, "--max-heap-mb=", 14) == 0) {
      char* end = nullptr;
      const unsigned long mb = strtoul(arg + 14, &end, 10);

      if (end == arg + 14 || *end != '\0' || mb == 0 || mb > 4095) {
        fprintf(stderr, "Forge: --max-heap-mb must be a whole number from 1 to 4095\n");
        return 2;
      }

      maxHeapBytes = static_cast<uint32_t>(mb) * 1024u * 1024u;
    } else if (strncmp(arg, "--allow-read=", 13) == 0 || strncmp(arg, "--allow-write=", 14) == 0 ||
               strncmp(arg, "--audit-log=", 12) == 0) {
      const bool read = arg[8] == 'r';
      const bool audit = arg[2] == 'a' && arg[3] == 'u';
      const char* value = strchr(arg, '=') + 1;
      hasPermissionOptions = true;

      if (*value == '\0') {
        fprintf(stderr, "Forge: %.*s needs a path, for example %.*sC:\\work\\data\n",
                static_cast<int>(value - arg - 1), arg, static_cast<int>(value - arg), arg);
        return 2;
      }

      forge::core::Result<forge::core::String> text =
          forge::core::String::Create(forge::core::StringView(value));

      if (text.HasError()) {
        return 1;
      }

      if (audit) {
        policy.auditLogPath.Swap(text.Value());
      } else if ((read ? policy.readPaths : policy.writePaths).PushBack(std::move(text.Value())).HasError()) {
        return 1;
      }
    } else if (strcmp(arg, "--allow-env") == 0) {
      policy.allEnv = true;
      hasPermissionOptions = true;
    } else if (strncmp(arg, "--allow-env=", 12) == 0) {
      hasPermissionOptions = true;
      const char* name = arg + 12;

      // A comma-separated list of names.
      while (*name != '\0') {
        const char* end = strchr(name, ',');
        const size_t length = end ? static_cast<size_t>(end - name) : strlen(name);

        if (length > 0) {
          forge::core::Result<forge::core::String> text =
              forge::core::String::Create(forge::core::StringView(name, length));

          if (text.HasError() || policy.envNames.PushBack(std::move(text.Value())).HasError()) {
            return 1;
          }
        }

        name += length + (end ? 1 : 0);
      }
    } else {
      break;
    }
  }

  if (argIndex >= argc) {
    PrintUsage();
    return 0;
  }

  std::string command = argv[argIndex];

  if (command == "--version") {
    printf("Forge v0.1.0\n");
    return 0;
  }

  if (command == "--help") {
    PrintUsage();
    return 0;
  }

  if (command.size() > 2 && command[0] == '-' && command[1] == '-' && command != "--self-test") {
    fprintf(stderr, "Forge: unknown option %s (see forge --help)\n", command.c_str());
    return 2;
  }

  // Phase 8.2: the self-test runs under its own fixed policy: read and
  // write in its scratch folder, and two environment variables.
  if (command == "--self-test") {
    if (hasPermissionOptions) {
      fprintf(stderr, "Forge: --self-test uses its own permissions; remove the --allow-* and "
                      "--audit-log options\n");
      return 2;
    }

    forge::core::Result<forge::core::String> scratchRead =
        forge::core::String::Create(forge::core::StringView(kFsScratchDir));
    forge::core::Result<forge::core::String> scratchWrite =
        forge::core::String::Create(forge::core::StringView(kFsScratchDir));
    forge::core::Result<forge::core::String> envPath =
        forge::core::String::Create(forge::core::StringView("PATH"));
    forge::core::Result<forge::core::String> envUnset =
        forge::core::String::Create(forge::core::StringView(kSelfTestUnsetEnv));

    if (scratchRead.HasError() || scratchWrite.HasError() || envPath.HasError() ||
        envUnset.HasError() || policy.readPaths.PushBack(std::move(scratchRead.Value())).HasError() ||
        policy.writePaths.PushBack(std::move(scratchWrite.Value())).HasError() ||
        policy.envNames.PushBack(std::move(envPath.Value())).HasError() ||
        policy.envNames.PushBack(std::move(envUnset.Value())).HasError()) {
      return 1;
    }
  }

  {
    forge::core::String message;

    if (!forge::kavach::Initialize(policy, message)) {
      fprintf(stderr, "Forge: %s\n", message.CStr());
      return 2;
    }
  }

  // Writes the audit log's closing records however ForgeMain returns.
  struct KavachScope {
    ~KavachScope() { forge::kavach::Shutdown(); }
  } kavachScope;

  if (!JS_Init()) { // this is where engine start
    return 1;
  }

  // Phase 7.9: real GC settings instead of a fixed 512 MB hard cap.
  // JS_NewContext's argument becomes JSGC_MAX_BYTES, a HARD heap limit
  // (exceeding it is a JS "out of memory" error), not a GC trigger. So,
  // like the SpiderMonkey shell: create the context with the engine's
  // default, then lift the cap (0xffffffff, the engine's own default for
  // JSGC_MAX_BYTES) unless --max-heap-mb asks for one, and let the engine
  // tune its GC heuristics to the machine's physical memory.
  JSContext* cx = JS_NewContext(JS::DefaultHeapMaxBytes); // new context

  if (!cx) {
    return 1;
  }

  JS_SetGCParameter(cx, JSGC_MAX_BYTES, maxHeapBytes);

  // Phase 8: lets Ctrl+C stop a script that never returns to the event loop.
  if (!JS_AddInterruptCallback(cx, ForgeInterruptCallback)) {
    return 1;
  }

  if (const forge::core::u64 physicalBytes = forge::core::platform::PhysicalMemoryBytes();
      physicalBytes > 0) {
    const forge::core::u64 physicalMb = physicalBytes / (1024u * 1024u);
    JS_SetGCParametersBasedOnAvailableMemory(
        cx, physicalMb > 0xffffffffu ? 0xffffffffu : static_cast<uint32_t>(physicalMb));
  }

  // Phase 7.9: async stack capture on every Promise reaction is the most
  // likely cause of Forge's slow Promise steps (study 10: ~1.3 us vs
  // ~113 ns in Bun). By default stacks are captured only for debuggees
  // (Forge has no debugger yet, so: never); --async-stacks turns full
  // capture back on. The cost: Error.stack inside async code does not
  // show the async callers. Benchmark both ways before deciding for good.
  JS::ContextOptionsRef(cx).setAsyncStack(true).setAsyncStackCaptureDebuggeeOnly(!asyncStacks);

  // Phase 7.9: every eval/new Function/WebAssembly compilation now passes
  // through ForgeCodeGenerationAllowed, so policy has a place to live.
  JS_SetSecurityCallbacks(cx, &kForgeSecurityCallbacks);
  // Phase 9.1: the module loader (runtime/Modules.cpp). Phase 8.4 installed
  // a hook that refused every import() here, because without one the engine
  // leaves the import() Promise pending forever.
  if (!forge::runtime::InitModules(cx)) {
    return 1;
  }

  // Phase 9.3: the wrapper policy between compartments (runtime/
  // Compartments.h). Installed for every program; it only acts once a
  // second compartment exists.
  forge::runtime::CompartmentHooks compartmentHooks;
  compartmentHooks.newGlobal = NewDependencyGlobal;
  compartmentHooks.defineDependencyGlobals = DefineDependencyGlobals;
  compartmentHooks.definePackageGlobals = DefinePackageGlobals;

  if (!forge::runtime::InitCompartments(cx, compartmentHooks)) {
    return 1;
  }

  if (!JS::InitSelfHostedCode(cx)) {
    return 1;
  } // SpiderMonkey's own JavaScript library.
  Runtime runtime(cx);

  forge::core::Result<void> initialized = runtime.Initialize();

  if (initialized.HasError()) {
    fprintf(stderr, "Forge: failed to initialize the event loop (native code %d)\n",
            initialized.Error().NativeCode());
    return 1;
  }

  // Phase 8: Ctrl+C / Ctrl+Break handling (see OnConsoleSignal).
  SignalHandlingScope signalScope;
  g_signalWake.callback = SignalWakeCompleted;

  {
    forge::core::LockGuard<forge::core::Mutex> lock(g_signalMutex);
    g_signalCx = cx;
    g_signalLoop = &runtime.Loop();
  }

  if (forge::core::platform::InstallConsoleSignalHandler(OnConsoleSignal).HasError()) {
    fprintf(stderr, "Forge: warning: Ctrl+C handling is not available\n");
  }

  // Phase 8: the script's own arguments (everything after its path).
  if (command != "--self-test") {
    g_scriptArgs = argv + argIndex + 1;
    g_scriptArgCount = argc - argIndex - 1;
  }

  // Everything from here down that touches `global` (including the
  // JSAutoRealm block below) lives in this outer scope, so `global` — a
  // JS::RootedObject, which unregisters itself from `cx`'s rooting list
  // when destroyed — is destroyed *before* JS_DestroyContext(cx) below,
  // not after. Originally `global` was declared at the same scope as
  // `cx`/`runtime`, so its destructor only ran when main() itself
  // returned, which is after JS_DestroyContext(cx) already ran a few
  // lines down — a real use-after-free (JS::Rooted<T>'s destructor
  // dereferences a now-dangling context pointer to unlink itself). This
  // was a pre-existing bug, not something the event-loop rewrite
  // introduced — it just never had a chance to fire before, because no
  // script had ever run to natural completion through a real
  // `mach`-built forge.exe until the Phase 0 benchmark scripts (see
  // HISTORY.md): hello.js's uncancelled setInterval never lets main()
  // reach this point on its own, so Ctrl+C always killed the process
  // first.
  {
    JS::RealmOptions options;
    SetForgeRealmOptions(options);  // Phase 7.9: no shared memory (see there)

    JS::RootedObject global(
        cx, JS_NewGlobalObject(cx, &globalClass, nullptr, JS::FireOnNewGlobalHook,
                               options)); // JavaScript universe is born
    if (!global) {
      return 1;
    }
    JS::SetReservedSlot(global, RuntimeSlot, JS::PrivateValue(&runtime));

    {
      JSAutoRealm ar(cx, global); // JSAutoRealm enters that JavaScript world.

      if (!JS::InitRealmStandardClasses(cx)) {
        return 1;
      }

      // Phase 8.2: remember the standard globals, so the op-table self-test
      // can tell them apart from what Forge adds below. Phase 9.3: always,
      // because the lockdown walk starts from them.
      static forge::core::Vector<forge::core::String> standardGlobalNames;

      {
        JS::RootedIdVector globalIds(cx);

        if (!js::GetPropertyKeys(cx, global, JSITER_OWNONLY | JSITER_HIDDEN, &globalIds)) {
          return 1;
        }

        for (size_t i = 0; i < globalIds.length(); ++i) {
          forge::core::String name;

          if (globalIds[i].isString() &&
              (!forge::runtime::AppendStringUtf8(cx, globalIds[i].toString(), name) ||
               standardGlobalNames.PushBack(std::move(name)).HasError())) {
            return 1;
          }
        }

        // Phase 10.1: the web APIs, before anything else can run. They are
        // walk roots for the lockdown like the engine's globals, but the
        // op-table self-test (R2) still sees them as Forge's (they have
        // rows in kavach/Ops.h), so it keeps the engine-only list.
        if (!forge::runtime::DefineWebApis(cx, global, forge::runtime::WebRealm::Program)) {
          ReportFatalException(cx, "startup");
          runtime.Shutdown();
          return 1;
        }

        static forge::core::Vector<forge::core::String> walkRoots;

        for (forge::core::Size i = 0; i < standardGlobalNames.Size(); ++i) {
          forge::core::String copy;

          if (copy.Append(standardGlobalNames[i].View()).HasError() ||
              walkRoots.PushBack(std::move(copy)).HasError()) {
            return 1;
          }
        }

        for (forge::core::Size i = 0; i < forge::runtime::kWebApiGlobalCount; ++i) {
          forge::core::String name;

          if (name.Append(forge::runtime::kWebApiGlobalNames[i]).HasError() ||
              walkRoots.PushBack(std::move(name)).HasError()) {
            return 1;
          }
        }

        if (!forge::runtime::SetStandardGlobalNames(walkRoots)) {
          return 1;
        }

        if (command == "--self-test") {
          g_standardGlobalNames = &standardGlobalNames;
        }
      } // Initialize standard JS class constructors, prototypes, and any top-level functions and constants associated with the standard classes
      JS_DefineFunction(cx, global, "clearTimeout", ClearTimeout, 1, 0);
      // Phase 8.2: clearInterval (required by the WinterTC minimum common
      // API). Timeouts and intervals share one id space, so it is the same
      // native, as in browsers.
      if (!JS_DefineFunction(cx, global, "clearInterval", ClearTimeout, 1, 0)) {
        return 1;
      }
      if (!JS_DefineFunction(cx, global, "setInterval", SetInterval, 2, 0)) {
        return 1;
      }
      JS_DefineFunction(cx, global, "queueMicrotask", QueueMicrotask, 1, 0);
      if (!JS_DefineFunction(cx, global, "print", Print, 0, 0)) {
        return 1;
      }
      if (!JS_DefineFunction(cx, global, "setTimeout", SetTimeout, 2, 0)) {
        return 1;
      }

      // globalThis.fs (Phase 7.3) -- defined unconditionally, same as
      // every flat global above, so it's available both to `forge
      // --self-test` (RunFsSmokeTests below) and to any real script
      // passed as argv[1].
      if (!forge::runtime::DefineFs(cx, global)) {
        return 1;
      }

      // Phase 8: console and the Forge namespace.
      if (!forge::runtime::DefineConsole(cx, global) || !DefineForgeNamespace(cx, global)) {
        ReportFatalException(cx, "startup");
        runtime.Shutdown();
        return 1;
      }

      // `forge --self-test` runs the Phase 7.2 marshalling smoke tests
      // (see RunMarshallingSmokeTests above) and the Phase 7.3 fs.*Sync
      // smoke tests (see RunFsSmokeTests above) against this real,
      // already-initialized JSContext/Realm, instead of treating argv[1]
      // as a script path below -- mirrors the --version/--help dispatch
      // above, just handled here (rather than before JS_Init()) because
      // it genuinely needs a live JSContext/Realm to run. Both suites
      // always run, even if the first one fails, so a single invocation
      // surfaces every failure at once rather than stopping at the first.
      if (command == "--self-test") {
        // Phase 8.2 (R2): before any other test can add globals.
        const bool opTableOk = SelfTest_OpTableCoversNatives(cx);
        printf("[self-test] %-40s %s\n", "op table covers every native (R2)",
               opTableOk ? "PASS" : "FAIL");
        const bool marshallingOk = RunMarshallingSmokeTests(cx);
        const bool runtimeSafetyOk = RunRuntimeSafetySmokeTests(cx);  // Phase 7.9
        const bool fsOk = RunFsSmokeTests(cx);
        // Phase 7.5.5: unlike the two suites above, this one calls
        // runtime.run() (possibly more than once -- see its own comment)
        // to actually drive the event loop, since that's the only way to
        // observe a real async fs.* completion. Must run after fsOk above
        // (not interleaved with it): both suites share the same scratch
        // directory and some of RunFsSmokeTests' *Sync cases are not
        // idempotent across ordering with this suite's own fixture setup.
        const bool fsAsyncOk = RunFsAsyncSmokeTests(cx, runtime);
        const bool consoleOk = RunConsoleAndForgeSmokeTests(cx);  // Phase 8
        const bool ok =
            opTableOk && marshallingOk && runtimeSafetyOk && fsOk && fsAsyncOk && consoleOk;
        printf("[self-test] %s\n", ok ? "ALL PASSED" : "FAILURES ABOVE");
        runtime.Shutdown();
        return ok ? 0 : 1;
      }

      // Note: argc < 2 is unreachable here — the argc == 1 case already
      // returned at the top of main(), so argc >= 2 is guaranteed by this
      // point. The old dead check has been removed.

      const char* scriptArg = argv[argIndex];

      // Phase 9.1 (D22): the program is an ES module. Its module root is
      // found first; a module outside it can never be loaded (D23).
      forge::core::String entryPath;
      forge::core::String setupMessage;

      if (!forge::kavach::SetUpProgramModules(forge::core::StringView(scriptArg), entryPath,
                                              setupMessage)) {
        forge::core::String line;
        line.Append("Forge: ").Ignore();
        line.Append(setupMessage.View()).Ignore();
        line.Append("\n").Ignore();
        WriteStderr(line.View());
        StopSignalHandling();
        runtime.Shutdown();
        return 1;
      }

      if (forge::runtime::RunEntryModule(cx, entryPath.View(), frozenIntrinsics) ==
          forge::runtime::EntryResult::Threw) {
        ReportFatalException(cx, scriptArg);

        // Phase 10.2: an "error" listener cancelled it; the program goes on
        // (its timers and promises still run), as in a browser or Deno.
        if (g_stopRequested) {
          // The module may have already called setTimeout/setInterval
          // before failing; release those before cx goes away, same
          // reasoning as the runtime.Shutdown() call after the event loop
          // below.
          StopSignalHandling();
          runtime.Shutdown();
          // Phase 8: Forge.exit(n) in the main module is not a failure.
          return g_exitRequested ? g_exitCode : 1;
        }
      }

      // Phase 8: the old "Result = <number>" line printed after a script
      // whose last statement was a number is gone; no other runtime does
      // that, and it corrupted the output of real programs.
      runtime.run();
    }
  } // end of the `global`-owning scope — global is destroyed here, cx is still alive.

  StopSignalHandling();
  forge::runtime::ShutdownModules(cx);
  forge::runtime::ShutdownCompartments(cx);
  forge::runtime::ShutdownWebApis();  // Phase 10.2: the program global's root
  runtime.Shutdown();
  JS_DestroyContext(cx);
  JS_ShutDown();

  // Phase 7.9: 1 after an uncaught exception or unhandled rejection
  // during the event loop (it used to be 0 no matter what).
  return g_exitCode;
}

#if defined(_WIN32)
// Phase 8: Windows passes the command line as UTF-16. The old main() got it
// converted to the ANSI code page, which turns any character outside that
// code page into '?'. wmain converts every argument to UTF-8 instead.
int wmain(int argc, wchar_t* wargv[]) {
  forge::core::Vector<forge::core::String> utf8Args;
  forge::core::Vector<char*> argv;

  if (utf8Args.Reserve(static_cast<forge::core::Size>(argc)).HasError() ||
      argv.Reserve(static_cast<forge::core::Size>(argc) + 1).HasError()) {
    fprintf(stderr, "Forge: out of memory reading the command line\n");
    return 1;
  }

  for (int i = 0; i < argc; ++i) {
    forge::core::String arg;
    forge::core::Size length = 0;

    while (wargv[i][length] != L'\0') {
      ++length;
    }

    if (forge::core::platform::AppendUtf16AsUtf8(wargv[i], length, arg).HasError() ||
        utf8Args.PushBack(std::move(arg)).HasError()) {
      fprintf(stderr, "Forge: could not read command-line argument %d\n", i);
      return 1;
    }
  }

  // The capacity was reserved above, so these pointers stay valid.
  for (int i = 0; i < argc; ++i) {
    argv.PushBack(utf8Args[static_cast<forge::core::Size>(i)].Data()).Ignore();
  }

  argv.PushBack(nullptr).Ignore();
  return ForgeMain(argc, argv.Data());
}
#else
int main(int argc, char* argv[]) { return ForgeMain(argc, argv); }
#endif
