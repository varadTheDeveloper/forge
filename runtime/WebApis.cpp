// Web-standard APIs (Phase 10.1). See WebApis.h and WebApis.js.

#include "runtime/WebApis.h"

#include <string.h>
#include <zlib.h>

#include <chrono>
#include <utility>

#include "js/Array.h"
#include "js/ArrayBuffer.h"
#include "js/CallAndConstruct.h"
#include "js/CallArgs.h"
#include "js/CompilationAndEvaluation.h"
#include "js/CompileOptions.h"
#include "js/ErrorReport.h"
#include "js/Exception.h"
#include "js/Object.h"
#include "js/PropertyAndElement.h"
#include "js/PropertyDescriptor.h"
#include "js/PropertySpec.h"
#include "js/Promise.h"
#include "js/SavedFrameAPI.h"
#include "js/SharedArrayBuffer.h"
#include "js/SourceText.h"
#include "js/StructuredClone.h"
#include "js/Stack.h"
#include "js/String.h"
#include "js/WeakMap.h"
#include "js/Utility.h"
#include "js/Wrapper.h"
#include "js/experimental/TypedData.h"
#include "jsapi.h"
#include "jsfriendapi.h"
#include "mozilla/Utf8.h"

#include "forge-core/String.h"
#include "forge-core/memory/MakeUnique.h"
#include "forge-core/memory/UniquePtr.h"
#include "forge-core/memory/Vector.h"
#include "runtime/Crypto.h"
#include "runtime/Encoding.h"
#include "runtime/Fs.h"
#include "runtime/JsUtil.h"
#include "runtime/Url.h"

namespace forge::runtime
{

const char* const kWebApiGlobalNames[] = {
    // Phase 10.1
    "DOMException",
    "TextDecoder",
    "TextEncoder",
    "atob",
    "btoa",
    // Phase 10.2
    "CustomEvent",
    "ErrorEvent",
    "Event",
    "EventTarget",
    "PromiseRejectionEvent",
    "navigator",
    "onerror",
    "onrejectionhandled",
    "onunhandledrejection",
    "reportError",
    "self",
    // Phase 10.3
    "AbortController",
    "AbortSignal",
    // Phase 10.4
    "MessageChannel",
    "MessageEvent",
    "MessagePort",
    "structuredClone",
    // Phase 10.5
    "URL",
    "URLSearchParams",
    // Phase 10.5.2
    "URLPattern",
    // Phase 10.6
    "Crypto",
    "CryptoKey",
    "Performance",
    "PerformanceEntry",
    "PerformanceMark",
    "PerformanceMeasure",
    "PerformanceObserver",
    "PerformanceObserverEntryList",
    "QuotaExceededError",
    "SubtleCrypto",
    "crypto",
    "performance",
    // Phase 10.7
    "Blob",
    "File",
    "FormData",
    "ReadableStream",
    "ReadableStreamDefaultReader",
    "ReadableStreamDefaultController",
    "CountQueuingStrategy",
    "ByteLengthQueuingStrategy",
    "WritableStream",
    "WritableStreamDefaultController",
    "WritableStreamDefaultWriter",
    "TransformStream",
    "TransformStreamDefaultController",
    "TextEncoderStream",
    "TextDecoderStream",
    "ReadableByteStreamController",
    "ReadableStreamBYOBReader",
    "ReadableStreamBYOBRequest",
    "CompressionStream",
    "DecompressionStream",
    // Phase 11
    "Headers",
    "Response",
    "Request",
};

const forge::core::Size kWebApiGlobalCount = sizeof(kWebApiGlobalNames) / sizeof(kWebApiGlobalNames[0]);

namespace
{

using forge::core::Size;
using forge::core::String;
using forge::core::u8;
using forge::core::Vector;
namespace encoding = forge::runtime::encoding;
namespace url = forge::runtime::url;

#include "runtime/WebApis.js.inc"

/// The source name of WebApis.js. Error stacks skip frames of every source
/// whose name starts with "forge:" (see MakeError).
constexpr const char kWebApisSourceName[] = "forge:web";

/// The most arguments a forwarded call passes on (no web API method takes
/// more than a few).
constexpr uint32_t kMaxForwardedArguments = 16;

/// Phase 10.2: the program's global object (DefineWebApis with
/// WebRealm::Program), where uncaught errors and rejections are dispatched.
JS::PersistentRootedObject* g_programGlobal = nullptr;

/// Set while an "error" event is being dispatched: an exception thrown by
/// one of its listeners is then uncaught at once (no second event), as in
/// the HTML Standard's "report an exception".
bool g_reportingException = false;

/// The time origin of Event.timeStamp (and, in Phase 10.6, performance).
std::chrono::steady_clock::time_point g_timeOrigin;
/// Phase 10.6: the time origin as a Unix time in microseconds
/// (performance.timeOrigin), read from the wall clock at the same moment.
long long g_timeOriginUnixMicroseconds = 0;
bool g_timeOriginSet = false;

/// A native called with arguments WebApis.js never passes: a bug in Forge,
/// reported as a TypeError rather than a crash.
bool Misuse(JSContext* cx, const char* native)
{
    JS_ReportErrorASCII(cx, "Forge: internal web API helper %s was called incorrectly", native);
    return false;
}

/// Copies the code units of `str` into `out`.
bool CopyUnits(JSContext* cx, JS::HandleString str, Vector<char16_t>& out)
{
    const size_t length = JS_GetStringLength(str);
    out.Clear();

    if (out.Reserve(static_cast<Size>(length)).HasError())
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    for (size_t i = 0; i < length; ++i)
    {
        if (out.PushBack(char16_t(0)).HasError())
        {
            JS_ReportOutOfMemory(cx);
            return false;
        }
    }

    return length == 0 || JS_CopyStringChars(cx, mozilla::Range<char16_t>(out.Data(), length), str);
}

JSString* NewString(JSContext* cx, const Vector<char16_t>& units)
{
    return units.Size() == 0 ? JS_GetEmptyString(cx)
                             : JS_NewUCStringCopyN(cx, units.Data(), static_cast<size_t>(units.Size()));
}

/// A string of one character per byte (Latin-1), as atob returns.
JSString* NewByteString(JSContext* cx, const char* bytes, Size count)
{
    return count == 0 ? JS_GetEmptyString(cx) : JS_NewStringCopyN(cx, bytes, static_cast<size_t>(count));
}

/// The bytes of an ArrayBuffer or ArrayBufferView, or of a wrapper of one.
/// A detached buffer has none. False if `obj` is neither. The pointer is
/// valid only until the next call that can run script or GC.
bool BufferSourceBytes(JSObject* obj, const u8** data, size_t* length)
{
    bool isSharedMemory = false;
    uint8_t* bytes = nullptr;
    size_t count = 0;

    if (JS_GetObjectAsArrayBufferView(obj, &count, &isSharedMemory, &bytes) ||
        JS::GetObjectAsArrayBuffer(obj, &count, &bytes))
    {
        *data = bytes;
        *length = bytes != nullptr ? count : 0;
        return true;
    }

    return false;
}

/// The realm's internals object (null if `global` is not one of Forge's
/// globals or DefineWebApis has not run in it).
JSObject* InternalsOf(JSObject* global)
{
    if (global == nullptr || JSCLASS_RESERVED_SLOTS(JS::GetClass(global)) <= kWebInternalsSlot)
    {
        return nullptr;
    }

    const JS::Value value = JS::GetReservedSlot(global, kWebInternalsSlot);
    return value.isObject() ? &value.toObject() : nullptr;
}

/// The value of `obj`'s own data property `name`, or undefined. Runs no
/// script (the objects read here are plain objects WebApis.js made).
bool GetOwnData(JSContext* cx, JS::HandleObject obj, const char* name, JS::MutableHandleValue value)
{
    value.setUndefined();
    JS::Rooted<mozilla::Maybe<JS::PropertyDescriptor>> desc(cx);

    if (!JS_GetOwnPropertyDescriptor(cx, obj, name, &desc))
    {
        return false;
    }

    if (desc.isSome() && desc->isDataDescriptor())
    {
        value.set(desc->value());
    }

    return true;
}

bool IsForgeSource(JSContext* cx, JS::HandleString source, bool* result)
{
    static constexpr char kPrefix[] = "forge:";
    constexpr size_t kPrefixLength = sizeof(kPrefix) - 1;
    *result = false;

    if (JS_GetStringLength(source) < kPrefixLength)
    {
        return true;
    }

    for (size_t i = 0; i < kPrefixLength; ++i)
    {
        char16_t c = 0;

        if (!JS_GetStringCharAt(cx, source, i, &c))
        {
            return false;
        }

        if (c != static_cast<char16_t>(kPrefix[i]))
        {
            return true;
        }
    }

    *result = true;
    return true;
}

/// The current stack from its first frame outside Forge's own scripts
/// (source names starting with "forge:"), with that frame's file, line and
/// column. `stack` may end up null (no such frame).
bool CaptureUserStack(JSContext* cx, JS::MutableHandleObject stack, JS::MutableHandleString fileName,
                      uint32_t* line, JS::TaggedColumnNumberOneOrigin* column)
{
    if (!JS::CaptureCurrentStack(cx, stack))
    {
        return false;
    }

    fileName.set(JS_GetEmptyString(cx));
    *line = 0;
    JS::RootedString source(cx);
    JS::RootedObject parent(cx);

    while (stack)
    {
        if (JS::GetSavedFrameSource(cx, nullptr, stack, &source) != JS::SavedFrameResult::Ok ||
            !source)
        {
            break;
        }

        bool internal = false;

        if (!IsForgeSource(cx, source, &internal))
        {
            return false;
        }

        if (!internal)
        {
            fileName.set(source);
            (void)JS::GetSavedFrameLine(cx, nullptr, stack, line);
            (void)JS::GetSavedFrameColumn(cx, nullptr, stack, column);
            break;
        }

        if (JS::GetSavedFrameParent(cx, nullptr, stack, &parent) != JS::SavedFrameResult::Ok)
        {
            parent = nullptr;
        }

        if (!parent &&
            JS::GetSavedFrameAsyncParent(cx, nullptr, stack, &parent) != JS::SavedFrameResult::Ok)
        {
            parent = nullptr;
        }

        stack.set(parent);
    }

    return true;
}

/// A new error of `type` whose stack, file name, line and column come from
/// the first frame outside Forge's own scripts, so an error a web API throws
/// points at the code that called it. With a null `message` it has no own
/// `message` property (DOMException keeps its message internally).
bool MakeError(JSContext* cx, JSExnType type, JS::HandleString message, JS::MutableHandleValue error)
{
    JS::RootedObject stack(cx);
    JS::RootedString fileName(cx);
    uint32_t line = 0;
    JS::TaggedColumnNumberOneOrigin column;

    if (!CaptureUserStack(cx, &stack, &fileName, &line, &column))
    {
        return false;
    }

    JS::Rooted<mozilla::Maybe<JS::Value>> cause(cx, mozilla::Nothing());
    return JS::CreateError(cx, type, stack, fileName, line,
                           JS::ColumnNumberOneOrigin(column.oneOriginValue()), nullptr, message,
                           cause, error);
}

/// Throws a TypeError made by MakeError. Always false.
bool ThrowWebTypeError(JSContext* cx, const char* message)
{
    JS::RootedString text(cx, JS_NewStringCopyZ(cx, message));
    JS::RootedValue error(cx);

    if (text && MakeError(cx, JSEXN_TYPEERR, text, &error))
    {
        JS_SetPendingException(cx, error);
    }

    return false;
}

//------------------------------------------------------------------------------
// The natives WebApis.js receives
//------------------------------------------------------------------------------

/// makeError(kind, message | undefined, prototype | undefined)
bool NativeMakeError(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 3 || !args[0].isInt32())
    {
        return Misuse(cx, "makeError");
    }

    const int32_t kind = args[0].toInt32();
    const JSExnType type = kind == 1 ? JSEXN_TYPEERR : kind == 2 ? JSEXN_RANGEERR : JSEXN_ERR;
    JS::RootedString message(cx, args[1].isString() ? args[1].toString() : nullptr);
    JS::RootedValue error(cx);

    if (!MakeError(cx, type, message, &error))
    {
        return false;
    }

    if (args[2].isObject())
    {
        JS::RootedObject obj(cx, &error.toObject());
        JS::RootedObject proto(cx, &args[2].toObject());

        if (!JS_SetPrototype(cx, obj, proto))
        {
            return false;
        }
    }

    args.rval().set(error);
    return true;
}

/// forward(name, self, argumentsObject, box): if `self` is a wrapper of an
/// object of another compartment, calls that compartment's member `name`
/// ("Interface.member", from its internals) on the object itself, with the
/// arguments wrapped into that compartment, puts the result (wrapped back)
/// in box.value and returns true. Otherwise returns false. Arguments and
/// results cross through the ordinary wrapper policy, so a forwarded call
/// can pass nothing an ordinary call through the wrapper could not.
bool NativeForward(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 4 || !args[0].isString() || !args[2].isObject() || !args[3].isObject())
    {
        return Misuse(cx, "forward");
    }

    args.rval().setBoolean(false);

    if (!args[1].isObject() || !js::IsCrossCompartmentWrapper(&args[1].toObject()))
    {
        return true;
    }

    JS::RootedObject target(cx, js::UncheckedUnwrap(&args[1].toObject()));

    if (!target || JS_IsDeadWrapper(target) || js::IsCrossCompartmentWrapper(target))
    {
        return true;
    }

    // The arguments, read in this realm from the arguments object the
    // script passed.
    JS::RootedObject argumentsObject(cx, &args[2].toObject());
    JS::RootedValue lengthValue(cx);

    if (!JS_GetProperty(cx, argumentsObject, "length", &lengthValue))
    {
        return false;
    }

    uint32_t count = lengthValue.isInt32() && lengthValue.toInt32() > 0
                         ? static_cast<uint32_t>(lengthValue.toInt32())
                         : 0;
    count = count < kMaxForwardedArguments ? count : kMaxForwardedArguments;
    JS::RootedValueVector values(cx);
    JS::RootedValue item(cx);

    for (uint32_t i = 0; i < count; ++i)
    {
        if (!JS_GetElement(cx, argumentsObject, i, &item) || !values.append(item))
        {
            return false;
        }
    }

    JS::RootedValue name(cx, args[0]);
    JS::RootedValue result(cx);
    JS::RootedValue exception(cx);
    bool called = false;
    bool ok = false;
    bool thrown = false;

    {
        JSAutoRealm ar(cx, target);
        // A realm without internals (or without the member) is simply not a
        // place to forward to: `called` stays false and nothing is thrown.
        JS::RootedObject internals(cx, InternalsOf(JS::CurrentGlobalOrNull(cx)));
        JS::RootedValue membersValue(cx);
        JS::RootedValue member(cx);
        JS::RootedId id(cx);

        ok = !internals || GetOwnData(cx, internals, "members", &membersValue);

        if (ok && membersValue.isObject())
        {
            JS::RootedObject members(cx, &membersValue.toObject());
            JS::Rooted<mozilla::Maybe<JS::PropertyDescriptor>> desc(cx);
            ok = JS_WrapValue(cx, &name) && JS_ValueToId(cx, name, &id) &&
                 JS_GetOwnPropertyDescriptorById(cx, members, id, &desc);

            if (ok && desc.isSome() && desc->isDataDescriptor() && desc->value().isObject() &&
                JS::IsCallable(&desc->value().toObject()))
            {
                member = desc->value();
            }
        }

        if (ok && member.isObject())
        {
            called = true;

            for (size_t i = 0; ok && i < values.length(); ++i)
            {
                ok = JS_WrapValue(cx, values[i]);
            }

            JS::RootedValue self(cx, JS::ObjectValue(*target));
            ok = ok && JS::Call(cx, self, member, JS::HandleValueArray(values), &result);
        }

        if (!ok)
        {
            thrown = TakePendingException(cx, &exception);
        }
    }

    if (!ok)
    {
        // Rethrow in this realm.
        if (thrown && JS_WrapValue(cx, &exception))
        {
            JS_SetPendingException(cx, exception);
        }

        return false;
    }

    if (!called)
    {
        return true;
    }

    JS::RootedObject box(cx, &args[3].toObject());

    if (!JS_WrapValue(cx, &result) || !JS_DefineProperty(cx, box, "value", result, JSPROP_ENUMERATE))
    {
        return false;
    }

    args.rval().setBoolean(true);
    return true;
}

/// encodingForLabel(label) -> encoding number, or -1 (not a label), -2 (a
/// label of "replacement"), -3 (an encoding Forge does not decode yet).
bool NativeEncodingForLabel(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isString())
    {
        return Misuse(cx, "encodingForLabel");
    }

    JS::RootedString label(cx, args[0].toString());
    Vector<char16_t> units;

    if (!CopyUnits(cx, label, units))
    {
        return false;
    }

    Size found = 0;

    switch (encoding::FindEncoding(units.Data(), units.Size(), found))
    {
    case encoding::LabelLookup::Supported:
        args.rval().setInt32(static_cast<int32_t>(found));
        break;
    case encoding::LabelLookup::Replacement:
        args.rval().setInt32(-2);
        break;
    case encoding::LabelLookup::Unsupported:
        args.rval().setInt32(-3);
        break;
    case encoding::LabelLookup::Unknown:
        args.rval().setInt32(-1);
        break;
    }

    return true;
}

/// encodingName(encoding) -> "utf-8", "windows-1252", ...
bool NativeEncodingName(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isInt32() || args[0].toInt32() < 0 ||
        static_cast<Size>(args[0].toInt32()) >= encoding::EncodingCount())
    {
        return Misuse(cx, "encodingName");
    }

    JSString* name = JS_NewStringCopyZ(cx, encoding::EncodingName(static_cast<Size>(args[0].toInt32())));

    if (!name)
    {
        return false;
    }

    args.rval().setString(name);
    return true;
}

/// isBufferSource(value) -> true for an ArrayBuffer or ArrayBufferView.
bool NativeIsBufferSource(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    const u8* data = nullptr;
    size_t length = 0;
    args.rval().setBoolean(args.length() >= 1 && args[0].isObject() &&
                           BufferSourceBytes(&args[0].toObject(), &data, &length));
    return true;
}

/// decode(encoding, pending | undefined, input | undefined, fatal, final)
///   -> [text, pending | undefined], or null when fatal decoding fails.
/// `pending` is the Uint8Array this native returned last time: the bytes of
/// an incomplete sequence, decoded before `input`.
bool NativeDecode(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 5 || !args[0].isInt32() || args[0].toInt32() < 0 ||
        static_cast<Size>(args[0].toInt32()) >= encoding::EncodingCount() ||
        !(args[1].isUndefined() || args[1].isObject()) ||
        !(args[2].isUndefined() || args[2].isObject()) || !args[3].isBoolean() ||
        !args[4].isBoolean())
    {
        return Misuse(cx, "decode");
    }

    const Size which = static_cast<Size>(args[0].toInt32());
    const bool fatal = args[3].toBoolean();
    const bool final = args[4].toBoolean();
    Vector<char16_t> text;
    Vector<u8> combined;
    Vector<u8> rest;
    encoding::Status status = encoding::Status::Ok;
    bool badInput = false;
    bool outOfMemory = false;

    {
        JS::AutoCheckCannotGC nogc(cx);
        const u8* pendingData = nullptr;
        size_t pendingLength = 0;
        const u8* inputData = nullptr;
        size_t inputLength = 0;

        if ((args[1].isObject() && !BufferSourceBytes(&args[1].toObject(), &pendingData, &pendingLength)) ||
            (args[2].isObject() && !BufferSourceBytes(&args[2].toObject(), &inputData, &inputLength)))
        {
            badInput = true;
        }
        else
        {
            const u8* data = inputData;
            size_t length = inputLength;

            if (pendingLength > 0)
            {
                outOfMemory = combined.Reserve(static_cast<Size>(pendingLength + inputLength)).HasError();

                for (size_t i = 0; !outOfMemory && i < pendingLength; ++i)
                {
                    outOfMemory = combined.PushBack(pendingData[i]).HasError();
                }

                for (size_t i = 0; !outOfMemory && i < inputLength; ++i)
                {
                    outOfMemory = combined.PushBack(inputData[i]).HasError();
                }

                data = combined.Data();
                length = static_cast<size_t>(combined.Size());
            }

            Size consumed = 0;

            if (!outOfMemory)
            {
                status = encoding::Decode(which, data, static_cast<Size>(length), fatal, final, text,
                                          consumed);
            }

            for (Size i = consumed; !outOfMemory && status == encoding::Status::Ok && i < length; ++i)
            {
                outOfMemory = rest.PushBack(data[i]).HasError();
            }
        }
    }

    if (badInput)
    {
        return Misuse(cx, "decode");
    }

    if (outOfMemory || status == encoding::Status::OutOfMemory)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    if (status == encoding::Status::Invalid)
    {
        args.rval().setNull();
        return true;
    }

    JS::RootedValueArray<2> pair(cx);
    JSString* string = NewString(cx, text);

    if (!string)
    {
        return false;
    }

    pair[0].setString(string);

    if (rest.Size() > 0)
    {
        JSObject* pending = Uint8ArrayFromBytes(cx, std::move(rest));

        if (!pending)
        {
            return false;
        }

        pair[1].setObject(*pending);
    }

    JSObject* array = JS::NewArrayObject(cx, pair);

    if (!array)
    {
        return false;
    }

    args.rval().setObject(*array);
    return true;
}

/// utf8Encode(string) -> Uint8Array (lone surrogates become U+FFFD).
bool NativeUtf8Encode(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isString())
    {
        return Misuse(cx, "utf8Encode");
    }

    JS::RootedString str(cx, args[0].toString());
    Vector<char16_t> units;
    Vector<u8> bytes;

    if (!CopyUnits(cx, str, units))
    {
        return false;
    }

    if (!encoding::EncodeUtf8(units.Data(), units.Size(), bytes))
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    JSObject* array = Uint8ArrayFromBytes(cx, std::move(bytes));

    if (!array)
    {
        return false;
    }

    args.rval().setObject(*array);
    return true;
}

/// utf8EncodeInto(string, destination) -> { read, written }. Throws a
/// TypeError unless `destination` is a Uint8Array.
bool NativeUtf8EncodeInto(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[0].isString())
    {
        return Misuse(cx, "utf8EncodeInto");
    }

    size_t capacity = 0;
    bool isSharedMemory = false;
    uint8_t* data = nullptr;

    if (!args[1].isObject() ||
        !JS_GetObjectAsUint8Array(&args[1].toObject(), &capacity, &isSharedMemory, &data))
    {
        return ThrowWebTypeError(cx, "TextEncoder.encodeInto: the destination is not a Uint8Array.");
    }

    // At most `capacity` code units fit (each needs a byte or more), plus one
    // to see whether a lead surrogate at the edge has its trail.
    JS::RootedString str(cx, args[0].toString());
    const size_t length = JS_GetStringLength(str);
    const size_t take = length <= capacity ? length : capacity + 1;
    JS::RootedString prefix(cx, take == length ? str.get() : JS_NewDependentString(cx, str, 0, take));
    Vector<char16_t> units;

    if (!prefix || !CopyUnits(cx, prefix, units))
    {
        return false;
    }

    Size read = 0;
    Size written = 0;

    {
        // The copy above can GC and move the buffer's data: look again.
        JS::AutoCheckCannotGC nogc(cx);

        if (JS_GetObjectAsUint8Array(&args[1].toObject(), &capacity, &isSharedMemory, &data) &&
            data != nullptr)
        {
            encoding::EncodeUtf8Into(units.Data(), units.Size(), data, static_cast<Size>(capacity),
                                     read, written);
        }
    }

    JS::RootedObject result(cx, JS_NewPlainObject(cx));
    JS::RootedValue readValue(cx, JS::NumberValue(static_cast<double>(read)));
    JS::RootedValue writtenValue(cx, JS::NumberValue(static_cast<double>(written)));

    if (!result || !JS_DefineProperty(cx, result, "read", readValue, JSPROP_ENUMERATE) ||
        !JS_DefineProperty(cx, result, "written", writtenValue, JSPROP_ENUMERATE))
    {
        return false;
    }

    args.rval().setObject(*result);
    return true;
}

/// atob(string) -> byte string, or null if `string` is not base64.
bool NativeAtob(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isString())
    {
        return Misuse(cx, "atob");
    }

    JS::RootedString str(cx, args[0].toString());
    Vector<char16_t> units;
    Vector<u8> bytes;

    if (!CopyUnits(cx, str, units))
    {
        return false;
    }

    const encoding::Status status = encoding::DecodeBase64(units.Data(), units.Size(), bytes);

    if (status == encoding::Status::OutOfMemory)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    if (status == encoding::Status::Invalid)
    {
        args.rval().setNull();
        return true;
    }

    JSString* result = NewByteString(cx, reinterpret_cast<const char*>(bytes.Data()), bytes.Size());

    if (!result)
    {
        return false;
    }

    args.rval().setString(result);
    return true;
}

/// btoa(string) -> base64, or null if a code unit is above U+00FF.
bool NativeBtoa(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isString())
    {
        return Misuse(cx, "btoa");
    }

    JS::RootedString str(cx, args[0].toString());
    Vector<char16_t> units;
    Vector<char> chars;

    if (!CopyUnits(cx, str, units))
    {
        return false;
    }

    const encoding::Status status = encoding::EncodeBase64(units.Data(), units.Size(), chars);

    if (status == encoding::Status::OutOfMemory)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    if (status == encoding::Status::Invalid)
    {
        args.rval().setNull();
        return true;
    }

    JSString* result = NewByteString(cx, chars.Data(), chars.Size());

    if (!result)
    {
        return false;
    }

    args.rval().setString(result);
    return true;
}

/// now() -> milliseconds since the time origin, in steps of 0.1 ms. A
/// coarse clock makes timing side channels harder (Spectre); browsers
/// that are not cross-origin isolated use the same step.
bool NativeNow(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    const auto elapsed = std::chrono::steady_clock::now() - g_timeOrigin;
    const long long tenthsOfMs =
        std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() / 100;
    args.rval().setDouble(static_cast<double>(tenthsOfMs) / 10.0);
    (void)cx;
    return true;
}

/// reportException(value, kind): an event listener threw `value` (kind 0),
/// or the program called reportError(value) (kind 1). Reports it (see
/// ReportException); never throws.
bool NativeReportException(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[1].isInt32())
    {
        return Misuse(cx, "reportException");
    }

    // The value's own stack is used when it is an Error; for any other value
    // the stack is the caller's (reportError's caller, or the dispatch).
    JS::RootedObject stack(cx);
    JS::RootedString fileName(cx);
    uint32_t line = 0;
    JS::TaggedColumnNumberOneOrigin column;

    if (!CaptureUserStack(cx, &stack, &fileName, &line, &column))
    {
        JS_ClearPendingException(cx);
        stack = nullptr;
    }

    JS::ExceptionStack exception(cx, args[0], stack);
    ReportException(cx, exception, args[1].toInt32() == 1 ? "reportError" : "an event listener");
    args.rval().setUndefined();
    return true;
}

/// scheduleTimeout(callback, milliseconds): AbortSignal.timeout's timer
/// (HostScheduleInternalTimer). `milliseconds` is an integer from 0 to
/// 2^53 - 1, already converted by the script.
bool NativeScheduleTimeout(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[0].isObject() || !JS::IsCallable(&args[0].toObject()) ||
        !args[1].isNumber())
    {
        return Misuse(cx, "scheduleTimeout");
    }

    JS::RootedObject callback(cx, &args[0].toObject());

    if (!HostScheduleInternalTimer(cx, callback, args[1].toNumber()))
    {
        return false;
    }

    args.rval().setUndefined();
    return true;
}

// -------------------------------------------------------------------------
// Phase 10.4: platform objects, structured clone, MessagePort, tasks
// -------------------------------------------------------------------------

bool CallProgramInternal(JSContext* cx, const char* name, const JS::HandleValueArray& argv,
                         JS::MutableHandleValue rval);

/// Every object a web API interface makes (an Event, a TextDecoder, ...) is
/// of this class rather than an ordinary object, as a browser's platform
/// objects are. The engine's structured clone therefore does not copy one
/// as if it were a plain object: it hands it to WriteClone, which refuses
/// it with a DataCloneError, as HTML says for an object that is not
/// serializable. State lives in WebApis.js (WeakMaps and the private
/// fields of subclasses).
const JSClass kPlatformObjectClass = {"PlatformObject", 0};

/// MessagePort objects: platform objects that are transferable.
const JSClass kMessagePortClass = {"MessagePort", 0};

/// The user tag of a MessagePort in a transfer map; its extraData is the
/// port's index in the serialization's list of ports (WebApis.js keeps the
/// ports' state, never C++).
constexpr uint32_t kTransferTagMessagePort = JS_SCTAG_USER_MIN + 1;

/// Index into the message's private list of serializable platform records.
constexpr uint32_t kCloneTagPlatform = JS_SCTAG_USER_MIN + 2;

/// What a DataCloneError says, by the engine's error id.
const char* CloneErrorText(uint32_t errorId)
{
    switch (errorId)
    {
    case JS_SCERR_RECURSION:
        return "the value is nested too deeply.";
    case JS_SCERR_TRANSFERABLE:
        return "an item of the transfer list cannot be transferred.";
    case JS_SCERR_DUP_TRANSFERABLE:
        return "the transfer list contains the same object twice.";
    case JS_SCERR_UNSUPPORTED_TYPE:
        return "the value cannot be cloned (a function, a symbol or another value that is not "
               "serializable).";
    case JS_SCERR_SHMEM_TRANSFERABLE:
        return "shared memory cannot be transferred.";
    case JS_SCERR_TYPED_ARRAY_DETACHED:
        return "an ArrayBuffer is detached or out of bounds.";
    case JS_SCERR_TRANSFERABLE_TWICE:
        return "an object was transferred twice.";
    default:
        return "the value cannot be cloned.";
    }
}

/// One serialized value (StructuredSerializeWithTransfer), owned by a
/// kCloneDataClass object until it is read or collected.
struct CloneData
{
    // The serializing compartment: only its MessagePorts can be transferred.
    JS::Compartment* compartment{nullptr};
    // Set by ReportCloneError, read right after the engine call.
    uint32_t errorId{0};
    bool errorReported{false};
    bool read{false};
    JSAutoStructuredCloneBuffer buffer;

    CloneData(const JSStructuredCloneCallbacks* callbacks)
        : buffer(JS::StructuredCloneScope::SameProcess, callbacks, this) {}
};

void FinalizeCloneData(JS::GCContext* gcx, JSObject* obj);

const JSClassOps kCloneDataClassOps = {
    nullptr,            // addProperty
    nullptr,            // delProperty
    nullptr,            // enumerate
    nullptr,            // newEnumerate
    nullptr,            // resolve
    nullptr,            // mayResolve
    FinalizeCloneData,  // finalize
    nullptr,            // call
    nullptr,            // construct
    nullptr,            // trace
};

const JSClass kCloneDataClass = {
    "ForgeCloneData",
    JSCLASS_HAS_RESERVED_SLOTS(1) | JSCLASS_FOREGROUND_FINALIZE,
    &kCloneDataClassOps,
};

CloneData* CloneDataOf(JSObject* obj)
{
    if (JS::GetClass(obj) != &kCloneDataClass)
    {
        return nullptr;
    }

    const JS::Value slot = JS::GetReservedSlot(obj, 0);
    return slot.isUndefined() ? nullptr : static_cast<CloneData*>(slot.toPrivate());
}

void FinalizeCloneData(JS::GCContext* gcx, JSObject* obj)
{
    (void)gcx;
    // Frees the data, and the contents of any ArrayBuffer transferred into
    // it and never read. MessagePorts need nothing here (FreeTransfer).
    js_delete(CloneDataOf(obj));
}

/// Throws a DataCloneError DOMException of the current realm.
bool ThrowDataCloneError(JSContext* cx, const char* where, const char* text)
{
    forge::core::String message;

    if (message.Append(forge::core::StringView(where)).HasError() ||
        message.Append(forge::core::StringView(": ")).HasError() ||
        message.Append(forge::core::StringView(text)).HasError())
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    JS::RootedString messageStr(cx, JS_NewStringCopyN(cx, message.Data(), message.Size()));
    JS::RootedString nameStr(cx, JS_NewStringCopyZ(cx, "DataCloneError"));

    if (!messageStr || !nameStr)
    {
        return false;
    }

    JS::RootedValueArray<2> argv(cx);
    argv[0].setString(messageStr);
    argv[1].setString(nameStr);
    JS::RootedValue error(cx);

    if (!CallProgramInternal(cx, "newDOMException", argv, &error))
    {
        return false;
    }

    JS_SetPendingException(cx, error);
    return false;
}

void ReportCloneError(JSContext* cx, uint32_t errorId, void* closure, const char* errorMessage)
{
    (void)cx;
    (void)errorMessage;
    auto* data = static_cast<CloneData*>(closure);

    if (data != nullptr && !data->errorReported)
    {
        data->errorReported = true;
        data->errorId = errorId;
    }
}

/// Private Blob, File and CryptoKey records live alongside this message.
/// SpiderMonkey handles graph identity, including repeated references.
bool WriteClone(JSContext* cx, JSStructuredCloneWriter* w, JS::HandleObject obj,
                bool* sameProcessScopeRequired, void* closure)
{
    (void)sameProcessScopeRequired;
    (void)closure;
    if (JS::GetClass(obj) == &kPlatformObjectClass)
    {
        JS::RootedValueArray<1> argv(cx);
        argv[0].setObject(*obj);
        JS::RootedValue index(cx);
        if (!CallProgramInternal(cx, "serializePlatform", argv, &index))
        {
            return false;
        }
        if (index.isInt32() && index.toInt32() >= 0)
        {
            return JS_WriteUint32Pair(w, kCloneTagPlatform, static_cast<uint32_t>(index.toInt32()));
        }
    }
    return ThrowDataCloneError(cx, "The value", "it contains an object that cannot be cloned (a web "
                               "API object such as an Event or AbortSignal, a MessagePort that is "
                               "not in the transfer list, the global object, a WeakMap, a Proxy, "
                               "...).");
}

JSObject* ReadClone(JSContext* cx, JSStructuredCloneReader* r, const JS::CloneDataPolicy& policy,
                    uint32_t tag, uint32_t data, void* closure)
{
    (void)r;
    (void)policy;
    (void)closure;
    if (tag == kCloneTagPlatform && data <= 0x7fffffff)
    {
        JS::RootedValueArray<1> argv(cx);
        argv[0].setInt32(static_cast<int32_t>(data));
        JS::RootedValue value(cx);
        if (!CallProgramInternal(cx, "deserializePlatform", argv, &value))
        {
            return nullptr;
        }
        if (value.isObject() && JS::GetClass(&value.toObject()) == &kPlatformObjectClass)
        {
            return &value.toObject();
        }
    }
    ThrowDataCloneError(cx, "The value", "the serialized data is not valid.");
    return nullptr;
}

/// A MessagePort of the serializing compartment that is not detached
/// (WebApis.js decides the latter). The engine has entered its realm.
bool CanTransferClone(JSContext* cx, JS::HandleObject obj, bool* sameProcessScopeRequired,
                      void* closure)
{
    (void)sameProcessScopeRequired;
    auto* data = static_cast<CloneData*>(closure);

    if (JS::GetClass(obj) != &kMessagePortClass || data == nullptr ||
        JS::GetCompartment(obj) != data->compartment)
    {
        return false;
    }

    JS::RootedValueArray<1> argv(cx);
    argv[0].setObject(*obj);
    JS::RootedValue result(cx);

    if (!CallProgramInternal(cx, "canTransferPort", argv, &result))
    {
        JS_ClearPendingException(cx);
        return false;
    }

    return result.isTrue();
}

/// Detaches a MessagePort (WebApis.js moves its state aside and returns
/// its index among this serialization's ports).
bool WriteTransferClone(JSContext* cx, JS::HandleObject obj, void* closure, uint32_t* tag,
                        JS::TransferableOwnership* ownership, void** content, uint64_t* extraData)
{
    (void)closure;

    if (JS::GetClass(obj) != &kMessagePortClass)
    {
        return ThrowDataCloneError(cx, "The transfer list", "the object cannot be transferred.");
    }

    JS::RootedValueArray<1> argv(cx);
    argv[0].setObject(*obj);
    JS::RootedValue index(cx);

    if (!CallProgramInternal(cx, "transferPort", argv, &index))
    {
        return false;
    }

    if (!index.isInt32() || index.toInt32() < 0)
    {
        return Misuse(cx, "transferPort");
    }

    *tag = kTransferTagMessagePort;
    *ownership = JS::SCTAG_TMO_CUSTOM;
    *content = nullptr;
    *extraData = static_cast<uint64_t>(index.toInt32());
    return true;
}

/// Makes the new MessagePort for a transferred one, in the reading realm.
bool ReadTransferClone(JSContext* cx, JSStructuredCloneReader* r, const JS::CloneDataPolicy& policy,
                       uint32_t tag, void* content, uint64_t extraData, void* closure,
                       JS::MutableHandleObject returnObject)
{
    (void)r;
    (void)policy;
    (void)content;
    (void)closure;

    if (tag != kTransferTagMessagePort || extraData > 0x7fffffff)
    {
        return false;
    }

    JS::RootedValueArray<1> argv(cx);
    argv[0].setInt32(static_cast<int32_t>(extraData));
    JS::RootedValue port(cx);

    if (!CallProgramInternal(cx, "adoptPort", argv, &port))
    {
        return false;
    }

    if (!port.isObject() || JS::GetClass(&port.toObject()) != &kMessagePortClass)
    {
        return Misuse(cx, "adoptPort");
    }

    returnObject.set(&port.toObject());
    return true;
}

/// A serialized MessagePort that is never read needs nothing from C++: its
/// state is in WebApis.js, which drops it with the message.
void FreeTransferClone(uint32_t tag, JS::TransferableOwnership ownership, void* content,
                       uint64_t extraData, void* closure)
{
    (void)tag;
    (void)ownership;
    (void)content;
    (void)extraData;
    (void)closure;
}

const JSStructuredCloneCallbacks kCloneCallbacks = {
    ReadClone,           // read
    WriteClone,          // write
    ReportCloneError,    // reportError
    ReadTransferClone,   // readTransfer
    WriteTransferClone,  // writeTransfer
    FreeTransferClone,   // freeTransfer
    CanTransferClone,    // canTransfer
    nullptr,             // sabCloned (SharedArrayBuffer is disabled)
};

/// createPlatformObject(proto, kind): a new platform object (kind 0) or
/// MessagePort (kind 1) whose prototype is `proto`.
bool NativeCreatePlatformObject(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[0].isObject() || !args[1].isInt32())
    {
        return Misuse(cx, "createPlatformObject");
    }

    JS::RootedObject proto(cx, &args[0].toObject());
    const JSClass* clasp = args[1].toInt32() == 1 ? &kMessagePortClass : &kPlatformObjectClass;
    JSObject* obj = JS_NewObjectWithGivenProto(cx, clasp, proto);

    if (!obj)
    {
        return false;
    }

    args.rval().setObject(*obj);
    return true;
}

/// serialize(value, transfer, where): StructuredSerializeWithTransfer in
/// the current realm. `transfer` is a null-prototype list (WebApis.js
/// converted the sequence). Returns the serialized data's handle; throws a
/// DataCloneError (or whatever a getter of the value threw).
bool NativeSerialize(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 3 || !args[1].isObject() || !args[2].isString())
    {
        return Misuse(cx, "serialize");
    }

    JS::RootedString whereStr(cx, args[2].toString());
    JS::UniqueChars where = JS_EncodeStringToUTF8(cx, whereStr);

    if (!where)
    {
        return false;
    }

    // The transfer list as a dense array the engine reads with GetElement.
    JS::RootedObject list(cx, &args[1].toObject());
    JS::RootedValue lengthValue(cx);

    if (!GetOwnData(cx, list, "length", &lengthValue) || !lengthValue.isInt32() ||
        lengthValue.toInt32() < 0)
    {
        return Misuse(cx, "serialize");
    }

    const uint32_t length = static_cast<uint32_t>(lengthValue.toInt32());
    JS::RootedValueVector items(cx);
    JS::RootedValue item(cx);

    for (uint32_t i = 0; i < length; ++i)
    {
        JS::RootedId id(cx, JS::PropertyKey::Int(static_cast<int32_t>(i)));
        JS::Rooted<mozilla::Maybe<JS::PropertyDescriptor>> desc(cx);

        if (!JS_GetOwnPropertyDescriptorById(cx, list, id, &desc))
        {
            return false;
        }

        item = desc.isSome() && desc->isDataDescriptor() ? desc->value() : JS::UndefinedValue();

        if (!items.append(item))
        {
            JS_ReportOutOfMemory(cx);
            return false;
        }
    }

    JS::RootedObject transferArray(cx, JS::NewArrayObject(cx, items));

    if (!transferArray)
    {
        return false;
    }

    CloneData* data = js_new<CloneData>(&kCloneCallbacks);

    if (!data)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    JS::RootedObject handle(cx, JS_NewObjectWithGivenProto(cx, &kCloneDataClass, nullptr));

    if (!handle)
    {
        js_delete(data);
        return false;
    }

    JS::SetReservedSlot(handle, 0, JS::PrivateValue(data));
    data->compartment = JS::GetCompartment(JS::CurrentGlobalOrNull(cx));
    JS::RootedValue transfer(cx, JS::ObjectValue(*transferArray));

    if (!data->buffer.write(cx, args[0], transfer, JS::CloneDataPolicy(), &kCloneCallbacks, data))
    {
        if (!JS_IsExceptionPending(cx) && data->errorReported)
        {
            return ThrowDataCloneError(cx, where.get(), CloneErrorText(data->errorId));
        }

        return false;
    }

    args.rval().setObject(*handle);
    return true;
}

/// deserialize(handle, where): StructuredDeserializeWithTransfer in the
/// current realm. A handle can be read once.
bool NativeDeserialize(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    CloneData* data = args.length() >= 2 && args[0].isObject() && args[1].isString()
                          ? CloneDataOf(&args[0].toObject())
                          : nullptr;

    if (data == nullptr || data->read)
    {
        return Misuse(cx, "deserialize");
    }

    JS::RootedString whereStr(cx, args[1].toString());
    JS::UniqueChars where = JS_EncodeStringToUTF8(cx, whereStr);

    if (!where)
    {
        return false;
    }

    data->read = true;
    data->errorReported = false;

    if (!data->buffer.read(cx, args.rval(), JS::CloneDataPolicy(), &kCloneCallbacks, data))
    {
        if (!JS_IsExceptionPending(cx) && data->errorReported)
        {
            return ThrowDataCloneError(cx, where.get(), CloneErrorText(data->errorId));
        }

        return false;
    }

    return true;
}

/// queueTask(callback): runs `callback` as a task of the event loop (after
/// the current task and its microtasks), in the current realm. It keeps
/// the program running until it has run (HostQueueTask).
bool NativeQueueTask(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isObject() || !JS::IsCallable(&args[0].toObject()))
    {
        return Misuse(cx, "queueTask");
    }

    JS::RootedObject callback(cx, &args[0].toObject());

    if (!HostQueueTask(cx, callback))
    {
        return false;
    }

    args.rval().setUndefined();
    return true;
}

// -------------------------------------------------------------------------
// Phase 10.5: URL and URLSearchParams (runtime/Url.h does the parsing)
// -------------------------------------------------------------------------

/// The eleven getter values of `record`, in runtime/Url.h's Getter order,
/// as a new array of strings (all ASCII).
bool UrlComponents(JSContext* cx, const url::Url& record, JS::MutableHandleValue rval)
{
    JS::RootedValueArray<url::kGetterCount> values(cx);
    // NewByteString copies its input. Retain the serialization buffer
    // across getters, starting with the usually longest value (href).
    url::Text text;
    for (Size i = 0; i < url::kGetterCount; ++i)
    {
        text.Clear();

        if (!url::Get(record, static_cast<url::Getter>(i), text))
        {
            JS_ReportOutOfMemory(cx);
            return false;
        }

        JSString* str = NewByteString(cx, text.Data(), text.Size());

        if (!str)
        {
            return false;
        }
        values[i].setString(str);
    }

    JSObject* array = JS::NewArrayObject(cx, values);

    if (!array)
    {
        return false;
    }

    rval.setObject(*array);
    return true;
}

/// Parses the string `value` into `record` (against `base` if not null).
/// False with an exception only when out of memory; `parsed` says whether
/// it is a valid URL.
bool ParseUrlString(JSContext* cx, JS::HandleValue value, const url::Url* base, url::Url& record,
                    bool& parsed)
{
    JS::RootedString str(cx, value.toString());
    Vector<char16_t> units;

    if (!CopyUnits(cx, str, units))
    {
        return false;
    }

    const url::Status status = url::Parse(units.Data(), units.Size(), base, record);

    if (status == url::Status::OutOfMemory)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    parsed = status == url::Status::Ok;
    return true;
}

/// urlParse(input, base) -> the components of the URL, or null if `input`
/// (or `base`, a string or undefined) is not a valid URL. The script has
/// made both USVStrings; a lone surrogate would become U+FFFD anyway.
bool NativeUrlParse(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[0].isString() || !(args[1].isString() || args[1].isUndefined()))
    {
        return Misuse(cx, "urlParse");
    }

    url::Url base;
    bool parsed = true;

    if (args[1].isString() && !ParseUrlString(cx, args[1], nullptr, base, parsed))
    {
        return false;
    }

    url::Url record;

    if (parsed && !ParseUrlString(cx, args[0], args[1].isString() ? &base : nullptr, record, parsed))
    {
        return false;
    }

    if (!parsed)
    {
        args.rval().setNull();
        return true;
    }

    return UrlComponents(cx, record, args.rval());
}

/// urlSet(href, setter, value) -> the components after the setter
/// (runtime/Url.h's Setter numbers), or null when the href setter is given
/// a string that is not a valid URL. `href` is the current href of a URL
/// object, which always parses back to the same URL (runtime/fuzz/UrlFuzz.cpp
/// checks that).
bool NativeUrlSet(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 3 || !args[0].isString() || !args[1].isInt32() || args[1].toInt32() < 0 ||
        args[1].toInt32() > static_cast<int32_t>(url::Setter::Hash) || !args[2].isString())
    {
        return Misuse(cx, "urlSet");
    }

    url::Url record;
    bool parsed = false;

    if (!ParseUrlString(cx, args[0], nullptr, record, parsed))
    {
        return false;
    }

    if (!parsed)
    {
        return Misuse(cx, "urlSet");
    }

    JS::RootedString value(cx, args[2].toString());
    Vector<char16_t> units;

    if (!CopyUnits(cx, value, units))
    {
        return false;
    }

    const url::Status status =
        url::Set(record, static_cast<url::Setter>(args[1].toInt32()), units.Data(), units.Size());

    if (status == url::Status::OutOfMemory)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    if (status == url::Status::Failure)
    {
        args.rval().setNull();
        return true;
    }

    return UrlComponents(cx, record, args.rval());
}

/// urlSetQuery(href, query) -> the components after setting the query to
/// `query`, already encoded by formEncode (the URLSearchParams update
/// steps; an empty string makes the query null).
bool NativeUrlSetQuery(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[0].isString() || !args[1].isString())
    {
        return Misuse(cx, "urlSetQuery");
    }

    url::Url record;
    bool parsed = false;

    if (!ParseUrlString(cx, args[0], nullptr, record, parsed))
    {
        return false;
    }

    JS::RootedString query(cx, args[1].toString());
    Vector<char16_t> units;

    if (!parsed || !CopyUnits(cx, query, units))
    {
        return parsed ? false : Misuse(cx, "urlSetQuery");
    }

    Vector<char> ascii;

    for (Size i = 0; i < units.Size(); ++i)
    {
        if (units[i] > 0x7F)
        {
            return Misuse(cx, "urlSetQuery");
        }

        if (ascii.PushBack(static_cast<char>(units[i])).HasError())
        {
            JS_ReportOutOfMemory(cx);
            return false;
        }
    }

    if (!url::SetEncodedQuery(record, ascii.Data(), ascii.Size()))
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    return UrlComponents(cx, record, args.rval());
}

/// formParse(string) -> [name, value, name, value, ...], the
/// application/x-www-form-urlencoded parser on the string's UTF-8.
bool NativeFormParse(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isString())
    {
        return Misuse(cx, "formParse");
    }

    JS::RootedString input(cx, args[0].toString());
    Vector<char16_t> units;
    Vector<char16_t> strings;
    Vector<Size> lengths;

    if (!CopyUnits(cx, input, units))
    {
        return false;
    }

    if (!url::FormParse(units.Data(), units.Size(), strings, lengths))
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    JS::RootedValueVector values(cx);
    Size offset = 0;

    for (Size i = 0; i < lengths.Size(); ++i)
    {
        JSString* str = lengths[i] == 0
            ? JS_GetEmptyString(cx)
            : JS_NewUCStringCopyN(cx, strings.Data() + offset, static_cast<size_t>(lengths[i]));
        offset += lengths[i];

        if (!str || !values.append(JS::StringValue(str)))
        {
            return false;
        }
    }

    JSObject* array = JS::NewArrayObject(cx, values);

    if (!array)
    {
        return false;
    }

    args.rval().setObject(*array);
    return true;
}

/// formEncode(string) -> the application/x-www-form-urlencoded
/// serialization of one name or value.
bool NativeFormEncode(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1 || !args[0].isString())
    {
        return Misuse(cx, "formEncode");
    }

    JS::RootedString input(cx, args[0].toString());
    Vector<char16_t> units;
    url::Text out;

    if (!CopyUnits(cx, input, units))
    {
        return false;
    }

    if (!url::FormEncode(units.Data(), units.Size(), out))
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    JSString* str = NewByteString(cx, out.Data(), out.Size());

    if (!str)
    {
        return false;
    }

    args.rval().setString(str);
    return true;
}

// -------------------------------------------------------------------------
// Phase 10.5.2: URLPattern (the pattern compiler is in WebApis.js)
// -------------------------------------------------------------------------

/// urlCanonicalize(kind, value, protocol) -> the canonical form of `value`
/// as a URL component (runtime/Url.h's Canonical numbers), or null if it
/// cannot be one. `protocol` is a string or undefined (the port steps only).
bool NativeUrlCanonicalize(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 3 || !args[0].isInt32() || args[0].toInt32() < 0 ||
        args[0].toInt32() > static_cast<int32_t>(url::Canonical::Hash) || !args[1].isString() ||
        !(args[2].isString() || args[2].isUndefined()))
    {
        return Misuse(cx, "urlCanonicalize");
    }

    JS::RootedString value(cx, args[1].toString());
    Vector<char16_t> units;
    Vector<char16_t> protocol;

    if (!CopyUnits(cx, value, units))
    {
        return false;
    }

    if (args[2].isString())
    {
        JS::RootedString protocolString(cx, args[2].toString());

        if (!CopyUnits(cx, protocolString, protocol))
        {
            return false;
        }
    }

    url::Text out;
    const url::Status status = url::Canonicalize(static_cast<url::Canonical>(args[0].toInt32()), units.Data(),
                                                 units.Size(), protocol.Data(), protocol.Size(), out);

    if (status == url::Status::OutOfMemory)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }

    if (status == url::Status::Failure)
    {
        args.rval().setNull();
        return true;
    }

    JSString* str = NewByteString(cx, out.Data(), out.Size());

    if (!str)
    {
        return false;
    }

    args.rval().setString(str);
    return true;
}

// -------------------------------------------------------------------------
// Phase 10.6: performance and crypto (runtime/Crypto.h)
// -------------------------------------------------------------------------

/// timeOrigin() -> the time origin as milliseconds since the Unix epoch,
/// in steps of 0.1 ms like now().
bool NativeTimeOrigin(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    args.rval().setDouble(static_cast<double>(g_timeOriginUnixMicroseconds / 100) / 10.0);
    (void)cx;
    return true;
}

/// getRandomValues(view) -> 0 when `view` was filled with random bytes;
/// 1 if it is not an integer typed array (TypeMismatchError); 2 if it is
/// longer than 65536 bytes (QuotaExceededError); 3 if it is not an
/// ArrayBufferView at all (TypeError). The checks are in the order of the
/// Web Cryptography API.
bool NativeGetRandomValues(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 1)
    {
        return Misuse(cx, "getRandomValues");
    }

    JSObject* view = args[0].isObject() ? js::CheckedUnwrapStatic(&args[0].toObject()) : nullptr;

    // A view of shared memory is not an ArrayBufferView here (the argument
    // is not [AllowShared]); Forge has no shared memory, so this is only a
    // guard.
    if (view == nullptr || !JS_IsArrayBufferViewObject(view) || JS::IsArrayBufferViewShared(view))
    {
        args.rval().setInt32(3);
        return true;
    }

    switch (JS_GetArrayBufferViewType(view))
    {
    case JS::Scalar::Int8:
    case JS::Scalar::Uint8:
    case JS::Scalar::Uint8Clamped:
    case JS::Scalar::Int16:
    case JS::Scalar::Uint16:
    case JS::Scalar::Int32:
    case JS::Scalar::Uint32:
    case JS::Scalar::BigInt64:
    case JS::Scalar::BigUint64:
        break;
    default:
        // Floats, and DataView (MaxTypedArrayViewType).
        args.rval().setInt32(1);
        return true;
    }

    const size_t length = JS_GetArrayBufferViewByteLength(view);

    if (length > 65536)
    {
        args.rval().setInt32(2);
        return true;
    }

    if (length == 0)
    {
        args.rval().setInt32(0);
        return true;
    }

    bool filled = false;
    {
        JS::AutoCheckCannotGC nogc;
        bool isSharedMemory = false;
        void* data = JS_GetArrayBufferViewData(view, &isSharedMemory, nogc);
        filled = data != nullptr && !isSharedMemory &&
                 crypto::RandomBytes(static_cast<u8*>(data), static_cast<Size>(length));
    }

    if (!filled)
    {
        JS_ReportErrorASCII(cx, "Forge: the system's random number generator failed");
        return false;
    }

    args.rval().setInt32(0);
    return true;
}

bool ReturnBytes(JSContext* cx, const JS::CallArgs& args, const u8* out, size_t outLength)
{
    JS::RootedObject buffer(cx, JS::NewArrayBuffer(cx, outLength));

    if (!buffer)
    {
        return false;
    }

    {
        JS::AutoCheckCannotGC nogc;
        bool isSharedMemory = false;
        uint8_t* bytes = JS::GetArrayBufferData(buffer, &isSharedMemory, nogc);
        memcpy(bytes, out, outLength);
    }

    args.rval().setObject(*buffer);
    return true;
}

/// digest(hash, data) -> a new ArrayBuffer with the digest of the bytes of
/// `data` (a BufferSource: a detached one has no bytes), or null if `data`
/// is a view of shared memory (not [AllowShared]; Forge has no shared
/// memory, so this is only a guard). `hash` is runtime/Crypto.h's Hash
/// number. Throws a plain error only if the system cannot compute digests
/// (not on Windows).
bool NativeDigest(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);

    if (args.length() < 2 || !args[0].isInt32() || args[0].toInt32() < 0 ||
        args[0].toInt32() > static_cast<int32_t>(crypto::Hash::Sha512) || !args[1].isObject())
    {
        return Misuse(cx, "digest");
    }

    const crypto::Hash hash = static_cast<crypto::Hash>(args[0].toInt32());
    u8 out[crypto::kMaxDigestLength];
    bool ok = false;
    {
        // The bytes are read and hashed with no chance of a GC (or of
        // script running) in between.
        JS::AutoCheckCannotGC nogc;
        const u8* data = nullptr;
        size_t length = 0;

        if (!BufferSourceBytes(&args[1].toObject(), &data, &length))
        {
            return Misuse(cx, "digest");
        }

        JSObject* view = js::CheckedUnwrapStatic(&args[1].toObject());

        if (view != nullptr && JS_IsArrayBufferViewObject(view) && JS::IsArrayBufferViewShared(view))
        {
            args.rval().setNull();
            return true;
        }

        ok = crypto::Digest(hash, data, static_cast<Size>(length), out);
    }

    if (!ok)
    {
        JS_ReportErrorASCII(cx, "Forge: digests are not available on this system yet");
        return false;
    }

    const size_t outLength = static_cast<size_t>(crypto::DigestLength(hash));
    return ReturnBytes(cx, args, out, outLength);
}

// Snapshot the exact view range without consulting user-defined getters.
// Reacquire the source after allocation because the GC can move it.
bool NativeCopyBufferSource(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    const u8* data = nullptr;
    size_t length = 0;

    if (argc != 1 || !args[0].isObject() ||
        !BufferSourceBytes(&args[0].toObject(), &data, &length))
    {
        return Misuse(cx, "copyBufferSource");
    }

    JS::RootedObject buffer(cx, JS::NewArrayBuffer(cx, length));
    if (!buffer)
    {
        return false;
    }

    if (length != 0)
    {
        JS::AutoCheckCannotGC nogc;
        size_t current = 0;
        bool shared = false;
        if (!BufferSourceBytes(&args[0].toObject(), &data, &current) || current != length)
        {
            return Misuse(cx, "copyBufferSource");
        }

        memcpy(JS::GetArrayBufferData(buffer, &shared, nogc), data, length);
    }

    args.rval().setObject(*buffer);
    return true;
}

// Key generation uses the OS generator directly. The public
// getRandomValues quota applies to typed-array fills only.
bool NativeGenerateKeyBytes(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 1 || !args[0].isInt32() || args[0].toInt32() <= 0 ||
        args[0].toInt32() > 0x20000000)
    {
        return Misuse(cx, "generateKeyBytes");
    }

    const auto count = static_cast<size_t>(args[0].toInt32());
    JS::RootedObject buffer(cx, JS::NewArrayBuffer(cx, count));
    if (!buffer)
    {
        return false;
    }

    JS::AutoCheckCannotGC nogc;
    bool shared = false;
    auto* bytes = JS::GetArrayBufferData(buffer, &shared, nogc);
    if (!bytes || !crypto::RandomBytes(bytes, count))
    {
        args.rval().setNull();
        return true;
    }

    args.rval().setObject(*buffer);
    return true;
}

// AES-CBC (counterBits == 0) or AES-CTR. CBC decryption returns the
// unpadded length separately so JS can trim its private output buffer.
bool NativeAesWrap(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 3 || !args[0].isBoolean() || !args[1].isObject() || !args[2].isObject())
    {
        return Misuse(cx, "aesWrap");
    }
    const bool unwrap = args[0].toBoolean();
    const u8* data = nullptr;
    Size length = 0;
    if (!BufferSourceBytes(&args[2].toObject(), &data, &length) || length % 8 ||
        length < (unwrap ? 24u : 16u) || length > 0xFFFFFFF7u)
    {
        args.rval().setNull();
        return true;
    }

    const Size capacity = unwrap ? length - 8 : length + 8;
    JS::RootedObject result(cx, JS::NewArrayBuffer(cx, capacity));
    if (!result)
    {
        return false;
    }

    {
        JS::AutoCheckCannotGC nogc;
        const u8* key = nullptr;
        Size keyLength = 0;
        bool shared = false;
        u8* output = JS::GetArrayBufferData(result, &shared, nogc);
        if (!BufferSourceBytes(&args[1].toObject(), &key, &keyLength) ||
            !BufferSourceBytes(&args[2].toObject(), &data, &length) ||
            !crypto::AesWrap(unwrap, key, keyLength, data, length, output, capacity))
        {
            args.rval().setNull();
            return true;
        }
    }
    args.rval().setObject(*result);
    return true;
}

bool NativeAesBlocks(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 5 || !args[0].isBoolean() || !args[1].isInt32() ||
        args[1].toInt32() < 0 || args[1].toInt32() > 128 ||
        !args[2].isObject() || !args[3].isObject() || !args[4].isObject())
    {
        return Misuse(cx, "aesBlocks");
    }
    const bool decrypt = args[0].toBoolean();
    const unsigned bits = static_cast<unsigned>(args[1].toInt32());
    const u8* data = nullptr;
    Size length = 0;
    if (!BufferSourceBytes(&args[4].toObject(), &data, &length) || length > 0xFFFFFFEFu)
    {
        args.rval().setNull();
        return true;
    }

    const Size capacity = bits || decrypt ? length : length + (16 - length % 16);
    JS::RootedObject result(cx, JS::NewArrayBuffer(cx, capacity));
    if (!result)
    {
        return false;
    }

    Size written = 0;
    {
        JS::AutoCheckCannotGC nogc;
        const u8* key = nullptr;
        const u8* iv = nullptr;
        Size keyLength = 0;
        Size ivLength = 0;
        bool shared = false;
        u8* output = JS::GetArrayBufferData(result, &shared, nogc);
        if (!BufferSourceBytes(&args[2].toObject(), &key, &keyLength) ||
            !BufferSourceBytes(&args[3].toObject(), &iv, &ivLength) ||
            !BufferSourceBytes(&args[4].toObject(), &data, &length) ||
            !crypto::AesBlocks(decrypt, bits, key, keyLength, iv, ivLength, data, length,
                               output, capacity, written))
        {
            args.rval().setNull();
            return true;
        }
    }

    JS::RootedValueArray<2> pair(cx);
    pair[0].setObject(*result);
    pair[1].setNumber(static_cast<double>(written));
    JSObject* values = JS::NewArrayObject(cx, pair);
    if (!values)
    {
        return false;
    }
    args.rval().setObject(*values);
    return true;
}

// aesGcm(decrypt, key, iv, additionalData, data, tagBytes). Only publish
// the result after CNG authenticates it. No JS pointers survive allocation.
bool NativeAesGcm(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 6 || !args[0].isBoolean() || !args[1].isObject() ||
        !args[2].isObject() || !args[3].isObject() || !args[4].isObject() ||
        !args[5].isInt32() || args[5].toInt32() < 12 || args[5].toInt32() > 16)
    {
        return Misuse(cx, "aesGcm");
    }

    const bool decrypt = args[0].toBoolean();
    const size_t tag = static_cast<size_t>(args[5].toInt32());
    const u8* data = nullptr;
    size_t length = 0;
    if (!BufferSourceBytes(&args[4].toObject(), &data, &length) ||
        (decrypt ? length < tag || length > 0xFFFFFFFFu : length > 0xFFFFFFFFu - tag))
    {
        args.rval().setNull();
        return true;
    }

    const size_t resultLength = decrypt ? length - tag : length + tag;
    JS::RootedObject result(cx, JS::NewArrayBuffer(cx, resultLength));
    if (!result)
    {
        return false;
    }

    JS::AutoCheckCannotGC nogc;
    const u8* key = nullptr;
    const u8* iv = nullptr;
    const u8* aad = nullptr;
    size_t keyLength = 0;
    size_t ivLength = 0;
    size_t aadLength = 0;
    bool shared = false;
    u8* output = JS::GetArrayBufferData(result, &shared, nogc);
    if (!BufferSourceBytes(&args[1].toObject(), &key, &keyLength) ||
        !BufferSourceBytes(&args[2].toObject(), &iv, &ivLength) ||
        !BufferSourceBytes(&args[3].toObject(), &aad, &aadLength) ||
        !BufferSourceBytes(&args[4].toObject(), &data, &length) ||
        !crypto::AesGcm(decrypt, key, keyLength, iv, ivLength, aad, aadLength,
                        data, length, tag, output, resultLength))
    {
        args.rval().setNull();
        return true;
    }

    args.rval().setObject(*result);
    return true;
}

// hmac(hash, key, data[, signature]) returns a tag or a verification result.
bool NativeHmac(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if ((argc != 3 && argc != 4) || !args[0].isInt32() || args[0].toInt32() < 0 ||
        args[0].toInt32() > static_cast<int32_t>(crypto::Hash::Sha512) ||
        !args[1].isObject() || !args[2].isObject() || (argc == 4 && !args[3].isObject()))
    {
        return Misuse(cx, "hmac");
    }

    const auto hash = static_cast<crypto::Hash>(args[0].toInt32());
    const size_t tagLength = crypto::DigestLength(hash);
    u8 tag[crypto::kMaxDigestLength];
    bool ok = false;
    {
        JS::AutoCheckCannotGC nogc;
        const u8* key = nullptr;
        const u8* data = nullptr;
        const u8* signature = nullptr;
        size_t keyLength = 0;
        size_t length = 0;
        size_t signatureLength = 0;
        if (!BufferSourceBytes(&args[1].toObject(), &key, &keyLength) ||
            !BufferSourceBytes(&args[2].toObject(), &data, &length) ||
            (argc == 4 && !BufferSourceBytes(&args[3].toObject(), &signature, &signatureLength)))
        {
            return Misuse(cx, "hmac");
        }

        // Tag length is public. Reject a mismatch before hashing the message.
        if (argc == 4 && signatureLength != tagLength)
        {
            args.rval().setBoolean(false);
            return true;
        }

        ok = crypto::Hmac(hash, key, keyLength, data, length, tag);
        if (ok && argc == 4)
        {
            // Read every byte of an equal-length tag.
            volatile u8 difference = 0;
            for (size_t i = 0; i < tagLength; ++i)
            {
                difference = static_cast<u8>(difference | (tag[i] ^ signature[i]));
            }

            args.rval().setBoolean(difference == 0);
            return true;
        }
    }

    if (!ok)
    {
        args.rval().setNull();
        return true;
    }

    return ReturnBytes(cx, args, tag, tagLength);
}

// Each private JS handle owns one zlib stream. No pointers into JS buffers
// remain in the stream between calls. A dropped transform is finalized too.
struct CompressionState
{
    z_stream stream{};
    bool decompress = false;
    bool active = false;

    void End() noexcept
    {
        if (active)
        {
            if (decompress)
            {
                inflateEnd(&stream);
            }
            else
            {
                deflateEnd(&stream);
            }
            active = false;
        }
    }

    ~CompressionState() { End(); }
};

void FinalizeCompression(JS::GCContext*, JSObject* obj)
{
    const JS::Value slot = JS::GetReservedSlot(obj, 0);
    if (!slot.isUndefined())
    {
        js_delete(static_cast<CompressionState*>(slot.toPrivate()));
    }
}

const JSClassOps kCompressionOps = {
    nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
    FinalizeCompression, nullptr, nullptr, nullptr,
};

const JSClass kCompressionClass = {
    "ForgeCompression", JSCLASS_HAS_RESERVED_SLOTS(1) | JSCLASS_FOREGROUND_FINALIZE,
    &kCompressionOps,
};

bool NativeOpenCompression(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 2 || !args[0].isBoolean() || !args[1].isInt32())
    {
        return Misuse(cx, "openCompression");
    }
    const int bits = args[1].toInt32();
    if (bits != 31 && bits != 15 && bits != -15)
    {
        return Misuse(cx, "openCompression");
    }

    JS::RootedObject handle(cx, JS_NewObjectWithGivenProto(cx, &kCompressionClass, nullptr));
    if (!handle)
    {
        return false;
    }
    CompressionState* state = js_new<CompressionState>();
    if (!state)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }
    JS::SetReservedSlot(handle, 0, JS::PrivateValue(state));
    state->decompress = args[0].toBoolean();
    const int status = state->decompress
        ? inflateInit2(&state->stream, bits)
        : deflateInit2(&state->stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, bits, 8, Z_DEFAULT_STRATEGY);
    if (status != Z_OK)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }
    state->active = true;
    args.rval().setObject(*handle);
    return true;
}

// A bounded step returns the number of bytes consumed and produced, and
// whether the wrapper's trailer was verified. JS applies backpressure.
bool NativeCompressionStep(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 4 || !args[0].isObject() ||
        JS::GetClass(&args[0].toObject()) != &kCompressionClass ||
        !args[1].isObject() || !args[2].isObject() || !args[3].isBoolean())
    {
        return Misuse(cx, "compressionStep");
    }
    const JS::Value slot = JS::GetReservedSlot(&args[0].toObject(), 0);
    auto* state = slot.isUndefined() ? nullptr : static_cast<CompressionState*>(slot.toPrivate());
    const bool finish = args[3].toBoolean();
    JS::RootedValueArray<3> result(cx);
    {
        JS::AutoCheckCannotGC nogc;
        const u8* input = nullptr;
        u8* output = nullptr;
        size_t count = 0;
        size_t capacity = 0;
        if (!state || !state->active ||
            !BufferSourceBytes(&args[1].toObject(), &input, &count) || count > 65536 ||
            !JS::GetObjectAsArrayBuffer(&args[2].toObject(), &capacity, &output) ||
            !output || capacity != 32768)
        {
            return Misuse(cx, "compressionStep");
        }
        z_stream& z = state->stream;
        z.next_in = const_cast<Bytef*>(input);
        z.avail_in = static_cast<uInt>(count);
        z.next_out = output;
        z.avail_out = static_cast<uInt>(capacity);
        const int flush = finish ? Z_FINISH : Z_NO_FLUSH;
        const int status = state->decompress ? inflate(&z, flush) : deflate(&z, flush);
        z.next_in = nullptr;
        z.next_out = nullptr;
        const int consumed = static_cast<int>(count - z.avail_in);
        const int written = static_cast<int>(capacity - z.avail_out);
        const bool ended = status == Z_STREAM_END;
        const bool failed = !ended && ((status != Z_OK && status != Z_BUF_ERROR) ||
            (!consumed && !written && (finish || count != 0)));
        if (ended || failed)
        {
            state->End();
        }
        if (failed)
        {
            args.rval().setNull();
            return true;
        }
        result[0].setInt32(consumed);
        result[1].setInt32(written);
        result[2].setBoolean(ended);
    }

    JSObject* values = JS::NewArrayObject(cx, result);
    if (!values)
    {
        return false;
    }
    args.rval().setObject(*values);
    return true;
}

// Only private, native byte copies cross the worker boundary. Roots and
// the intrusive pending list are owned exclusively by the runtime thread.
struct DerivationJob : forge::core::platform::IoCompletion
{
    JSContext* cx;
    JS::PersistentRootedObject promise;
    JS::PersistentRootedObject destination;
    DerivationJob* next = nullptr;
    DerivationJob* previous = nullptr;
    crypto::Derivation request{};
    bool success = false;

    DerivationJob(JSContext* context, JSObject* result, JSObject* output)
        : forge::core::platform::IoCompletion{}, cx(context), promise(context, result),
          destination(context, output) {}

    static void Clear(u8* data, size_t length) noexcept
    {
        if (data)
        {
            SecureZeroMemory(data, length);
            js_free(data);
        }
    }

    ~DerivationJob()
    {
        Clear(request.secret, request.secretLength);
        Clear(request.salt, request.saltLength);
        Clear(request.info, request.infoLength);
        Clear(request.output, request.outputLength);
    }
};

DerivationJob* g_derivations = nullptr;

void RemoveDerivation(DerivationJob* job)
{
    if (job->previous)
    {
        job->previous->next = job->next;
    }
    else
    {
        g_derivations = job->next;
    }
    if (job->next)
    {
        job->next->previous = job->previous;
    }
    js_delete(job);
}

void DerivationCompleted(forge::core::platform::IoCompletion* self, DWORD, ULONG_PTR, bool, DWORD)
{
    auto* job = static_cast<DerivationJob*>(self);
    JSContext* cx = job->cx;
    {
        JSAutoRealm realm(cx, job->promise);
        if (job->success)
        {
            JS::AutoCheckCannotGC nogc;
            u8* bytes = nullptr;
            size_t length = 0;
            job->success = JS::GetObjectAsArrayBuffer(job->destination, &length, &bytes) &&
                           length == job->request.outputLength && bytes;
            if (job->success)
            {
                memcpy(bytes, job->request.output, length);
            }
        }
        // Settle with a boolean. Derived non-extractable bytes must never
        // participate in promise thenable resolution.
        JS::RootedValue value(cx, JS::BooleanValue(job->success));
        if (!JS::ResolvePromise(cx, job->promise, value))
        {
            JS_ClearPendingException(cx);
        }
    }
    HostAsyncFinished(cx);
    RemoveDerivation(job);
    HostMicrotaskCheckpoint(cx);
}

bool CopyDerivationInput(JSObject* object, u8*& result, Size& length)
{
    const u8* source = nullptr;
    if (!BufferSourceBytes(object, &source, &length) || length > 0xFFFFFFFFu)
    {
        return false;
    }
    if (length)
    {
        result = static_cast<u8*>(js_malloc(length));
        if (!result)
        {
            return false;
        }
        memcpy(result, source, length);
    }
    return true;
}

bool NativeDerive(JSContext* cx, unsigned argc, JS::Value* vp)
{
    JS::CallArgs args = JS::CallArgsFromVp(argc, vp);
    if (argc != 7 || !args[0].isBoolean() || !args[1].isInt32() || args[1].toInt32() < 0 ||
        args[1].toInt32() > static_cast<int32_t>(crypto::Hash::Sha512) ||
        !args[2].isInt32() || !args[3].isObject() || !args[4].isObject() ||
        !args[5].isObject() || !args[6].isObject())
    {
        return Misuse(cx, "derive");
    }
    JS::RootedObject promise(cx, JS::NewPromiseObject(cx, nullptr));
    if (!promise)
    {
        return false;
    }
    auto* job = js_new<DerivationJob>(cx, promise.get(), &args[6].toObject());
    if (!job)
    {
        JS_ReportOutOfMemory(cx);
        return false;
    }
    auto& d = job->request;
    d.hkdf = args[0].toBoolean();
    d.hash = static_cast<crypto::Hash>(args[1].toInt32());
    d.iterations = static_cast<forge::core::u32>(args[2].toInt32());
    u8* output = nullptr;
    if (!JS::GetObjectAsArrayBuffer(job->destination, &d.outputLength, &output) ||
        !d.outputLength || d.outputLength > 0x20000000u ||
        !CopyDerivationInput(&args[3].toObject(), d.secret, d.secretLength) ||
        !CopyDerivationInput(&args[4].toObject(), d.salt, d.saltLength) ||
        !CopyDerivationInput(&args[5].toObject(), d.info, d.infoLength) ||
        !(d.output = static_cast<u8*>(js_malloc(d.outputLength))))
    {
        js_delete(job);
        JS_ReportOutOfMemory(cx);
        return false;
    }
    job->callback = &DerivationCompleted;
    job->next = g_derivations;
    if (g_derivations)
    {
        g_derivations->previous = job;
    }
    g_derivations = job;

    auto* loop = &HostIoLoop(cx);
    HostAsyncStarted(cx);
    auto submitted = HostWorkerPool(cx).Submit([job, loop]() {
        job->success = crypto::Derive(job->request);
        loop->PostCompletion(job, 0, 0).Ignore();
    });
    if (submitted.HasError())
    {
        HostAsyncFinished(cx);
        RemoveDerivation(job);
        JS_ReportOutOfMemory(cx);
        return false;
    }
    args.rval().setObject(*promise);
    return true;
}

const JSFunctionSpec kNatives[] = {
    JS_FN("makeError", NativeMakeError, 3, 0),
    JS_FN("forward", NativeForward, 4, 0),
    JS_FN("encodingForLabel", NativeEncodingForLabel, 1, 0),
    JS_FN("encodingName", NativeEncodingName, 1, 0),
    JS_FN("isBufferSource", NativeIsBufferSource, 1, 0),
    JS_FN("decode", NativeDecode, 5, 0),
    JS_FN("utf8Encode", NativeUtf8Encode, 1, 0),
    JS_FN("utf8EncodeInto", NativeUtf8EncodeInto, 2, 0),
    JS_FN("atob", NativeAtob, 1, 0),
    JS_FN("btoa", NativeBtoa, 1, 0),
    JS_FN("now", NativeNow, 0, 0),
    JS_FN("reportException", NativeReportException, 2, 0),
    JS_FN("scheduleTimeout", NativeScheduleTimeout, 2, 0),
    // Phase 10.4
    JS_FN("createPlatformObject", NativeCreatePlatformObject, 2, 0),
    JS_FN("serialize", NativeSerialize, 3, 0),
    JS_FN("deserialize", NativeDeserialize, 2, 0),
    JS_FN("queueTask", NativeQueueTask, 1, 0),
    // Phase 10.5
    JS_FN("urlParse", NativeUrlParse, 2, 0),
    JS_FN("urlSet", NativeUrlSet, 3, 0),
    JS_FN("urlSetQuery", NativeUrlSetQuery, 2, 0),
    JS_FN("formParse", NativeFormParse, 1, 0),
    JS_FN("formEncode", NativeFormEncode, 1, 0),
    // Phase 10.5.2
    JS_FN("urlCanonicalize", NativeUrlCanonicalize, 3, 0),
    // Phase 10.6
    JS_FN("timeOrigin", NativeTimeOrigin, 0, 0),
    JS_FN("getRandomValues", NativeGetRandomValues, 1, 0),
    JS_FN("digest", NativeDigest, 2, 0),
    JS_FN("copyBufferSource", NativeCopyBufferSource, 1, 0),
    JS_FN("generateKeyBytes", NativeGenerateKeyBytes, 1, 0),
    JS_FN("aesWrap", NativeAesWrap, 3, 0),
    JS_FN("aesBlocks", NativeAesBlocks, 5, 0),
    JS_FN("aesGcm", NativeAesGcm, 6, 0),
    JS_FN("openCompression", NativeOpenCompression, 2, 0),
    JS_FN("compressionStep", NativeCompressionStep, 4, 0),
    JS_FN("derive", NativeDerive, 7, 0),
    JS_FN("hmac", NativeHmac, 3, 0),
    JS_FS_END,
};

bool CountOwnKeys(JSContext* cx, JS::HandleObject obj, size_t* count)
{
    JS::RootedIdVector keys(cx);

    if (!js::GetPropertyKeys(cx, obj, JSITER_OWNONLY | JSITER_HIDDEN | JSITER_SYMBOLS, &keys))
    {
        return false;
    }

    *count = keys.length();
    return true;
}

/// Calls internals.<name>(argv) of the program's realm, which the caller
/// has entered. False (with an exception pending, or none after an
/// uncatchable error) if it could not be called or threw.
bool CallProgramInternal(JSContext* cx, const char* name, const JS::HandleValueArray& argv,
                         JS::MutableHandleValue rval)
{
    JS::RootedObject internals(cx, InternalsOf(JS::CurrentGlobalOrNull(cx)));
    JS::RootedValue function(cx);

    if (!internals || !GetOwnData(cx, internals, name, &function) || !function.isObject())
    {
        if (!JS_IsExceptionPending(cx))
        {
            JS_ReportErrorASCII(cx, "Forge: the web API internal %s is missing", name);
        }

        return false;
    }

    return JS::Call(cx, JS::UndefinedHandleValue, function, argv, rval);
}

JSString* NewUtf8String(JSContext* cx, const char* text)
{
    return text != nullptr ? JS_NewStringCopyUTF8Z(cx, JS::ConstUTF8CharsZ(text, strlen(text)))
                           : JS_GetEmptyString(cx);
}

} // namespace

void ShutdownDerivations()
{
    while (g_derivations)
    {
        RemoveDerivation(g_derivations);
    }
}

bool DefineWebApis(JSContext* cx, JS::HandleObject global, WebRealm kind)
{
    if (kind == WebRealm::Program)
    {
        if (g_programGlobal != nullptr)
        {
            JS_ReportErrorASCII(cx, "Forge: the program's web APIs were defined twice");
            return false;
        }

        forge::core::Result<forge::core::memory::UniquePtr<JS::PersistentRootedObject>> made =
            forge::core::memory::MakeUnique<JS::PersistentRootedObject>(cx, global);

        if (made.HasError())
        {
            JS_ReportOutOfMemory(cx);
            return false;
        }

        g_programGlobal = made.Value().Release();
        g_timeOrigin = std::chrono::steady_clock::now();
        g_timeOriginUnixMicroseconds = std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        g_timeOriginSet = true;
    }
    else if (g_programGlobal == nullptr || !g_timeOriginSet)
    {
        JS_ReportErrorASCII(cx, "Forge: a package's web APIs were defined before the program's");
        return false;
    }

    if (JSCLASS_RESERVED_SLOTS(JS::GetClass(global)) <= kWebInternalsSlot)
    {
        JS_ReportErrorASCII(cx, "Forge: the global object has no slot for the web APIs");
        return false;
    }

    JS::RootedObject internals(cx, JS_NewObjectWithGivenProto(cx, nullptr, nullptr));
    JS::RootedObject natives(cx, JS_NewObjectWithGivenProto(cx, nullptr, nullptr));

    if (!internals || !natives || !JS_DefineFunctions(cx, natives, kNatives))
    {
        return false;
    }

    JS::SetReservedSlot(global, kWebInternalsSlot, JS::ObjectValue(*internals));

    String source;

    for (const char* piece : kWebApisSourcePieces)
    {
        if (source.Append(piece).HasError())
        {
            JS_ReportOutOfMemory(cx);
            return false;
        }
    }

    size_t keysBefore = 0;

    if (!CountOwnKeys(cx, global, &keysBefore))
    {
        return false;
    }

    JS::CompileOptions options(cx);
    options.setFileAndLine(kWebApisSourceName, 1);
    JS::SourceText<mozilla::Utf8Unit> text;
    JS::RootedValue setUp(cx);

    if (!text.init(cx, source.Data(), source.Size(), JS::SourceOwnership::Borrowed) ||
        !JS::Evaluate(cx, options, text, &setUp))
    {
        return false;
    }

    if (!setUp.isObject() || !JS::IsCallable(&setUp.toObject()))
    {
        JS_ReportErrorASCII(cx, "Forge: the web API script did not produce a function");
        return false;
    }

    JS::RootedValueArray<3> argv(cx);
    argv[0].setObject(*natives);
    argv[1].setObject(*global);
    argv[2].setObject(*internals);
    JS::RootedValue ignored(cx);

    if (!JS::Call(cx, JS::UndefinedHandleValue, setUp, argv, &ignored))
    {
        return false;
    }

    // Rule 4 of WebApis.js: exactly the listed globals were added.
    size_t keysAfter = 0;

    if (!CountOwnKeys(cx, global, &keysAfter))
    {
        return false;
    }

    bool allPresent = keysAfter == keysBefore + kWebApiGlobalCount;

    for (Size i = 0; allPresent && i < kWebApiGlobalCount; ++i)
    {
        if (!JS_HasOwnProperty(cx, global, kWebApiGlobalNames[i], &allPresent))
        {
            return false;
        }
    }

    if (!allPresent)
    {
        JS_ReportErrorASCII(cx, "Forge: runtime/WebApis.js and kWebApiGlobalNames disagree");
        return false;
    }

    return true;
}

bool GetDomExceptionFields(JSContext* cx, JS::HandleObject obj, JS::MutableHandleValue name,
                           JS::MutableHandleValue message, bool* found)
{
    *found = false;
    JS::RootedObject internals(cx, InternalsOf(JS::CurrentGlobalOrNull(cx)));
    JS::RootedValue mapValue(cx);

    if (!internals || !GetOwnData(cx, internals, "domExceptions", &mapValue) || !mapValue.isObject())
    {
        return !JS_IsExceptionPending(cx);
    }

    JS::RootedObject map(cx, &mapValue.toObject());
    JS::RootedValue key(cx, JS::ObjectValue(*obj));
    JS::RootedValue recordValue(cx);

    if (!JS::GetWeakMapEntry(cx, map, key, &recordValue))
    {
        return false;
    }

    if (!recordValue.isObject())
    {
        return true;
    }

    JS::RootedObject record(cx, &recordValue.toObject());

    if (!GetOwnData(cx, record, "name", name) || !GetOwnData(cx, record, "message", message))
    {
        return false;
    }

    *found = true;
    return true;
}

void ShutdownWebApis()
{
    delete g_programGlobal;
    g_programGlobal = nullptr;
}

void ReportException(JSContext* cx, const JS::ExceptionStack& exception, const char* context)
{
    if (g_programGlobal == nullptr || g_reportingException)
    {
        HostReportUncaught(cx, exception, context);
        return;
    }

    // The ErrorEvent's fields, from the error report: it runs no script (no
    // getter, no toString), so reporting cannot be hijacked by the value.
    String message;
    String fileName;
    uint32_t line = 0;
    uint32_t column = 0;

    {
        JS::ErrorReportBuilder report(cx);

        if (report.init(cx, exception, JS::ErrorReportBuilder::NoSideEffects))
        {
            if (report.toStringResult())
            {
                message.Append(report.toStringResult().c_str()).Ignore();
            }

            if (const JSErrorReport* r = report.report())
            {
                if (r->filename)
                {
                    fileName.Append(r->filename.c_str()).Ignore();
                }

                line = r->lineno;
                column = r->column.oneOriginValue();
            }
        }

        JS_ClearPendingException(cx);
    }

    bool notCanceled = true;
    g_reportingException = true;

    {
        JS::RootedObject programGlobal(cx, *g_programGlobal);
        JSAutoRealm ar(cx, programGlobal);
        JS::RootedValueArray<5> argv(cx);
        argv[0].set(exception.exception());
        JSString* messageString = NewUtf8String(cx, message.CStr());
        JSString* fileString = messageString ? NewUtf8String(cx, fileName.CStr()) : nullptr;
        bool ok = messageString && fileString;

        if (ok)
        {
            argv[1].setString(messageString);
            argv[2].setString(fileString);
            argv[3].setNumber(line);
            argv[4].setNumber(column);
            JS::RootedValue rval(cx);
            ok = JS_WrapValue(cx, argv[0]) && CallProgramInternal(cx, "dispatchError", argv, &rval);
            notCanceled = !ok || rval.isTrue();
        }

        JS_ClearPendingException(cx);
    }

    g_reportingException = false;

    if (notCanceled)
    {
        HostReportUncaught(cx, exception, context);
    }
}

void FireUnhandledRejection(JSContext* cx, JS::HandleObject promise, bool* handled)
{
    *handled = false;

    if (g_programGlobal == nullptr)
    {
        return;
    }

    bool canceled = false;

    {
        JS::RootedValueArray<2> argv(cx);
        argv[0].setObject(*promise);
        argv[1].set(JS::GetPromiseResult(promise));
        JS::RootedObject programGlobal(cx, *g_programGlobal);
        JSAutoRealm ar(cx, programGlobal);
        JS::RootedValue rval(cx);
        canceled = JS_WrapValue(cx, argv[0]) && JS_WrapValue(cx, argv[1]) &&
                   CallProgramInternal(cx, "dispatchUnhandledRejection", argv, &rval) &&
                   rval.isFalse();
        JS_ClearPendingException(cx);
    }

    if (!canceled)
    {
        return;
    }

    *handled = true;

    // HTML: a rejection still without a handler after its event joins the
    // "outstanding rejected promises", which fire rejectionhandled later.
    if (!JS::GetPromiseIsHandled(promise))
    {
        JS::RootedValue promiseValue(cx, JS::ObjectValue(*promise));
        JS::RootedObject programGlobal(cx, *g_programGlobal);
        JSAutoRealm ar(cx, programGlobal);
        JS::RootedValue rval(cx);

        if (!JS_WrapValue(cx, &promiseValue) ||
            !CallProgramInternal(cx, "rememberRejection", JS::HandleValueArray(promiseValue), &rval))
        {
            JS_ClearPendingException(cx);
        }
    }
}

void FireRejectionHandled(JSContext* cx, JS::HandleObject promise)
{
    if (g_programGlobal == nullptr)
    {
        return;
    }

    JS::RootedValueArray<2> argv(cx);
    argv[0].setObject(*promise);
    argv[1].set(JS::GetPromiseResult(promise));
    JS::RootedObject programGlobal(cx, *g_programGlobal);
    JSAutoRealm ar(cx, programGlobal);
    JS::RootedValue rval(cx);

    if (!JS_WrapValue(cx, argv[0]) || !JS_WrapValue(cx, argv[1]) ||
        !CallProgramInternal(cx, "dispatchRejectionHandled", argv, &rval))
    {
        JS_ClearPendingException(cx);
    }
}

} // namespace forge::runtime
