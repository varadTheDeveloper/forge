// Forge's web-standard APIs, the WebIDL layer (Phase 10, PHASE10_DESIGN.md,
// decision D27).
//
// runtime/WebApis.cpp evaluates this file once in every realm (the
// program's and each package compartment's), right after the engine's own
// classes and before any other script, and calls the function with:
//
//   natives    Forge's C++ helpers for this file (byte work: UTF-8, base64,
//              the other decoders; errors with clean stacks; calls on objects
//              of another compartment; the coarse clock; reporting an
//              exception). The object is never reachable from any other
//              script.
//   global     the realm's global object.
//   internals  an object only this file and C++ hold (a reserved slot of the
//              global): the DOMException records, which console output reads
//              without running script; the members table used to forward
//              calls across compartments; and (Phase 10.2) the functions C++
//              calls to dispatch uncaught errors and rejections, in the
//              program's realm only.
//
// Rules for this file (it runs where user code can later change any
// built-in object):
//   1. Everything a function needs when it is CALLED is captured here, at
//      set-up, before user code exists: no `Foo.prototype.bar(...)`, no
//      array destructuring or spread or for-of (they use the array
//      iterator), no method call on a value user code made.
//   2. State lives in private fields or in WeakMaps captured here. Lists
//      are null-prototype array-likes, so appending never reaches a setter
//      on Array.prototype or Object.prototype.
//   3. WebIDL conversions (ToString, dictionary members) do run user code,
//      exactly where the standards say they do, and nowhere else.
//   4. Every global this file defines is listed in kWebApiGlobalNames in
//      WebApis.cpp; DefineWebApis checks that the two agree.
//
// tools/gen-webapis.py turns this file into runtime/WebApis.js.inc; CI
// checks that the two match.

(function (natives, global, internals) {
  'use strict';

  // ------------------------------------------------------------------
  // Primordials
  // ------------------------------------------------------------------

  const uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
  const ObjectDefineProperty = Object.defineProperty;
  const ObjectFreeze = Object.freeze;
  const ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
  const ObjectGetPrototypeOf = Object.getPrototypeOf;
  const ObjectSetPrototypeOf = Object.setPrototypeOf;
  const ErrorPrototype = Error.prototype;
  const WeakMapCtor = WeakMap;
  const WeakMapGet = uncurryThis(WeakMap.prototype.get);
  const WeakMapSet = uncurryThis(WeakMap.prototype.set);
  const StringPrototypeSlice = uncurryThis(String.prototype.slice);
  const StringPrototypeToWellFormed = uncurryThis(String.prototype.toWellFormed);
  const SymbolToStringTag = Symbol.toStringTag;
  // Phase 10.2
  const ObjectCreate = Object.create;
  const ReflectApply = Reflect.apply;
  const MapCtor = Map;
  const MapGet = uncurryThis(Map.prototype.get);
  const MapSet = uncurryThis(Map.prototype.set);
  const WeakSetCtor = WeakSet;
  const WeakSetAdd = uncurryThis(WeakSet.prototype.add);
  const WeakSetHas = uncurryThis(WeakSet.prototype.has);
  const WeakSetDelete = uncurryThis(WeakSet.prototype.delete);
  // Phase 10.3
  const MathTrunc = Math.trunc;
  const MathMin = Math.min;
  const ReflectOwnKeys = Reflect.ownKeys;
  const ReflectGetOwnPropertyDescriptor = Reflect.getOwnPropertyDescriptor;
  // Phase 10.5.2 (URLPattern).
  const RegExpCtor = RegExp;
  const RegExpPrototypeExec = uncurryThis(RegExp.prototype.exec);
  const StringFromCodePoint = String.fromCodePoint;
  const StringPrototypeCodePointAt = uncurryThis(String.prototype.codePointAt);
  const StringPrototypeToLowerCase = uncurryThis(String.prototype.toLowerCase);
  const StringPrototypeLastIndexOf = uncurryThis(String.prototype.lastIndexOf);
  const StringPrototypeStartsWith = uncurryThis(String.prototype.startsWith);
  const JSONParse = JSON.parse;
  const isArray = Array.isArray;
  const JSONStringify = JSON.stringify;
  const SymbolIterator = Symbol.iterator;
  // %IteratorPrototype%, the prototype of WebIDL iterator prototypes.
  const IteratorPrototype = ObjectGetPrototypeOf(ObjectGetPrototypeOf([][SymbolIterator]()));
  const WeakRefCtor = WeakRef;
  const WeakRefDeref = uncurryThis(WeakRef.prototype.deref);
  // Phase 10.4
  const MapDelete = uncurryThis(Map.prototype.delete);
  // Phase 10.6
  const PromiseCtor = Promise;
  const Uint8ArrayCtor = Uint8Array;
  const bufferLength = uncurryThis(ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get);
  const MathCeil = Math.ceil;
  const Uint8ArrayFromBase64 = Uint8Array.fromBase64;
  const Uint8ArrayToBase64 = uncurryThis(Uint8Array.prototype.toBase64);
  const typedArrayBuffer = uncurryThis(ObjectGetOwnPropertyDescriptor(
    ObjectGetPrototypeOf(Uint8Array.prototype), 'buffer').get);

  const {
    makeError,
    forward,
    encodingForLabel,
    encodingName,
    isBufferSource,
    decode: nativeDecode,
    utf8Encode,
    utf8EncodeInto,
    atob: nativeAtob,
    btoa: nativeBtoa,
    now,
    reportException,
    scheduleTimeout,
    createPlatformObject,
    serialize: nativeSerialize,
    deserialize: nativeDeserialize,
    queueTask,
    urlParse,
    urlSet,
    urlSetQuery,
    formParse,
    formEncode,
    urlCanonicalize,
    timeOrigin: nativeTimeOrigin,
    getRandomValues: nativeGetRandomValues,
    digest: nativeDigest,
    copyBufferSource,
    generateKeyBytes,
    hmac: nativeHmac,
    derive: nativeDerive,
    openCompression,
    compressionStep,
    aesGcm: nativeAesGcm,
    aesWrap: nativeAesWrap,
    aesBlocks: nativeAesBlocks,
  } = natives;

  // makeError kinds. The stack of an error made by makeError starts at the
  // first frame outside Forge's own scripts, so errors point at user code.
  const kError = 0;
  const kTypeError = 1;
  const kRangeError = 2;

  function typeError(message) {
    return makeError(kTypeError, message, undefined);
  }

  function rangeError(message) {
    return makeError(kRangeError, message, undefined);
  }

  // ------------------------------------------------------------------
  // WebIDL helpers
  // ------------------------------------------------------------------

  // "Interface.member" -> the method or getter. A method of one
  // compartment called on an object of another (which reaches it as a
  // cross-compartment wrapper) fails its brand check; `forward` then calls
  // the object's own compartment's member on the object itself, the way
  // the engine's built-in methods handle wrappers.
  const members = { __proto__: null };
  internals.members = members;

  function notBranded(iface, member, self, args) {
    const result = { __proto__: null, value: undefined };

    if (forward(`${iface}.${member}`, self, args, result)) {
      return result.value;
    }

    throw typeError(`'${member}' called on an object that does not implement interface ${iface}.`);
  }

  function requireArguments(count, required, where) {
    if (count < required) {
      throw typeError(`${where}: ${required} argument${required === 1 ? '' : 's'} required, ` +
                      `but only ${count} present.`);
    }
  }

  // WebIDL dictionary conversion: undefined and null are an empty
  // dictionary; any other non-object is a TypeError. Members are then read
  // with ordinary [[Get]], in lexicographic order, by the caller.
  function toDictionary(value, where) {
    if (value === undefined || value === null) {
      return undefined;
    }

    const type = typeof value;

    if (type !== 'object' && type !== 'function') {
      throw typeError(`${where}: the options argument is not an object.`);
    }

    return value;
  }

  // Interface objects: members enumerable (WebIDL), a @@toStringTag, the
  // constants, the global property (writable, configurable, not
  // enumerable). `exposed` false: no global property (Navigator).
  function defineInterface(ctor, name, constants, exposed = true) {
    const proto = ctor.prototype;
    const keys = ObjectGetOwnPropertyNames(proto);

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];

      if (key === 'constructor') {
        continue;
      }

      const desc = ObjectGetOwnPropertyDescriptor(proto, key);
      desc.enumerable = true;
      ObjectDefineProperty(proto, key, desc);
      members[`${name}.${key}`] = desc.get !== undefined ? desc.get : desc.value;

      if (desc.set !== undefined) {
        members[`${name}.${key}=`] = desc.set;
      }
    }

    // Static operations are enumerable too (AbortSignal.abort, ...).
    const statics = ObjectGetOwnPropertyNames(ctor);

    for (let i = 0; i < statics.length; i++) {
      const key = statics[i];

      if (key !== 'length' && key !== 'name' && key !== 'prototype') {
        const desc = ObjectGetOwnPropertyDescriptor(ctor, key);
        desc.enumerable = true;
        ObjectDefineProperty(ctor, key, desc);
      }
    }

    ObjectDefineProperty(proto, SymbolToStringTag, {
      value: name, writable: false, enumerable: false, configurable: true,
    });

    for (let i = 0; constants !== undefined && i < constants.length; i++) {
      const constant = { value: i + 1, writable: false, enumerable: true, configurable: false };
      ObjectDefineProperty(ctor, constants[i], constant);
      ObjectDefineProperty(proto, constants[i], constant);
    }

    if (exposed) {
      ObjectDefineProperty(global, name, {
        value: ctor, writable: true, enumerable: false, configurable: true,
      });
    }
  }

  // WebIDL "unsigned long": ToNumber, then modulo 2^32 (NaN and the
  // infinities are 0). A BigInt or Symbol throws, as ToNumber does.
  function toUnsignedLong(value) {
    return (+value) >>> 0;
  }

  // WebIDL USVString: ToString, then lone surrogates become U+FFFD.
  function toUSVString(value) {
    return StringPrototypeToWellFormed(`${value}`);
  }

  // WebIDL callback interface or callback function arguments: any object.
  function isObject(value) {
    return value !== null && (typeof value === 'object' || typeof value === 'function');
  }

  // Phase 10.4: a new platform object for an interface's constructor. It is
  // of a class of its own (WebApis.cpp, kPlatformObjectClass), not an
  // ordinary object, so structured clone refuses it with a DataCloneError
  // instead of copying it as a plain object. Its prototype comes from
  // new.target, as WebIDL's "create a new object implementing the
  // interface" says (so subclasses work), else the interface's own. Base
  // classes keep their state in WeakMaps; subclasses may use private
  // fields, which are added to the object super() returns.
  const kPlatformObject = 0;
  const kMessagePortObject = 1;

  function platformObject(newTarget, fallbackProto, kind = kPlatformObject) {
    const proto = newTarget === undefined ? fallbackProto : newTarget.prototype;
    return createPlatformObject(isObject(proto) ? proto : fallbackProto, kind);
  }

  // ------------------------------------------------------------------
  // DOMException (WebIDL)
  // ------------------------------------------------------------------

  // Error object -> frozen { name, message, code }. Read by the getters,
  // and by console output in C++ (WebApis.cpp, GetDomExceptionFields).
  const domExceptions = new WeakMapCtor();
  internals.domExceptions = domExceptions;

  // The WebIDL "error names" table, for names with a legacy code.
  const legacyCodes = {
    __proto__: null,
    IndexSizeError: 1,
    HierarchyRequestError: 3,
    WrongDocumentError: 4,
    InvalidCharacterError: 5,
    NoModificationAllowedError: 7,
    NotFoundError: 8,
    NotSupportedError: 9,
    InUseAttributeError: 10,
    InvalidStateError: 11,
    SyntaxError: 12,
    InvalidModificationError: 13,
    NamespaceError: 14,
    InvalidAccessError: 15,
    TypeMismatchError: 17,
    SecurityError: 18,
    NetworkError: 19,
    AbortError: 20,
    URLMismatchError: 21,
    QuotaExceededError: 22,
    TimeoutError: 23,
    InvalidNodeTypeError: 24,
    DataCloneError: 25,
  };

  // The legacy constants, valued 1 to 25 in this order.
  const legacyConstants = [
    'INDEX_SIZE_ERR', 'DOMSTRING_SIZE_ERR', 'HIERARCHY_REQUEST_ERR', 'WRONG_DOCUMENT_ERR',
    'INVALID_CHARACTER_ERR', 'NO_DATA_ALLOWED_ERR', 'NO_MODIFICATION_ALLOWED_ERR',
    'NOT_FOUND_ERR', 'NOT_SUPPORTED_ERR', 'INUSE_ATTRIBUTE_ERR', 'INVALID_STATE_ERR',
    'SYNTAX_ERR', 'INVALID_MODIFICATION_ERR', 'NAMESPACE_ERR', 'INVALID_ACCESS_ERR',
    'VALIDATION_ERR', 'TYPE_MISMATCH_ERR', 'SECURITY_ERR', 'NETWORK_ERR', 'ABORT_ERR',
    'URL_MISMATCH_ERR', 'QUOTA_EXCEEDED_ERR', 'TIMEOUT_ERR', 'INVALID_NODE_TYPE_ERR',
    'DATA_CLONE_ERR',
  ];

  // A DOMException is a real Error object (so it has a stack, and
  // Error.prototype.toString works), whose prototype is
  // DOMException.prototype and whose name, message and code are internal:
  // none of them is an own property.
  class DOMException {
    constructor(message = undefined, name = undefined) {
      message = message === undefined ? '' : `${message}`;
      name = name === undefined ? 'Error' : `${name}`;
      // `this` already has new.target's prototype (or this realm's
      // DOMException.prototype); the Error takes it over.
      const error = makeError(kError, undefined, ObjectGetPrototypeOf(this));
      const code = legacyCodes[name];
      WeakMapSet(domExceptions, error, ObjectFreeze({
        __proto__: null, name, message, code: code === undefined ? 0 : code,
      }));
      return error;
    }

    get name() {
      const record = WeakMapGet(domExceptions, this);
      return record !== undefined ? record.name : notBranded('DOMException', 'name', this, arguments);
    }

    get message() {
      const record = WeakMapGet(domExceptions, this);
      return record !== undefined ? record.message
                                  : notBranded('DOMException', 'message', this, arguments);
    }

    get code() {
      const record = WeakMapGet(domExceptions, this);
      return record !== undefined ? record.code : notBranded('DOMException', 'code', this, arguments);
    }
  }

  // WebIDL: DOMException.prototype inherits from Error.prototype (so
  // toString and instanceof Error work), while DOMException itself inherits
  // from Function.prototype, which `class ... extends Error` would not give.
  ObjectSetPrototypeOf(DOMException.prototype, ErrorPrototype);
  defineInterface(DOMException, 'DOMException', legacyConstants);

  // QuotaExceededError (WebIDL), Phase 10.6: a DOMException with a quota
  // and a requested amount (either may be null). Made like DOMException,
  // without `extends`, so making one never calls a parent that user code
  // put in place.
  const quotaRecords = new WeakMapCtor();

  function makeQuotaExceededError(proto, message, quota, requested) {
    const error = makeError(kError, undefined, proto);
    WeakMapSet(domExceptions, error, ObjectFreeze({
      __proto__: null, name: 'QuotaExceededError', message, code: 22,
    }));
    WeakMapSet(quotaRecords, error, ObjectFreeze({ __proto__: null, quota, requested }));
    return error;
  }

  // WebIDL double: a finite number.
  function toDouble(value, where) {
    const number = +value;

    if (number !== number || number === Infinity || number === -Infinity) {
      throw typeError(`${where} is not a finite number.`);
    }

    return number;
  }

  class QuotaExceededError {
    constructor(message = undefined, options = undefined) {
      message = message === undefined ? '' : `${message}`;
      const dictionary = toDictionary(options, 'QuotaExceededError constructor');
      let quota = null;
      let requested = null;

      if (dictionary !== undefined) {
        const quotaValue = dictionary.quota;

        if (quotaValue !== undefined) {
          quota = toDouble(quotaValue, "QuotaExceededError constructor: 'quota'");
        }

        const requestedValue = dictionary.requested;

        if (requestedValue !== undefined) {
          requested = toDouble(requestedValue, "QuotaExceededError constructor: 'requested'");
        }
      }

      if ((quota !== null && quota < 0) || (requested !== null && requested < 0)) {
        throw rangeError('QuotaExceededError constructor: quota and requested cannot be negative.');
      }

      if (quota !== null && requested !== null && requested < quota) {
        throw rangeError('QuotaExceededError constructor: requested cannot be less than quota.');
      }

      return makeQuotaExceededError(ObjectGetPrototypeOf(this), message, quota, requested);
    }

    get quota() {
      const record = WeakMapGet(quotaRecords, this);
      return record !== undefined ? record.quota : notBranded('QuotaExceededError', 'quota', this, arguments);
    }

    get requested() {
      const record = WeakMapGet(quotaRecords, this);
      return record !== undefined ? record.requested
                                  : notBranded('QuotaExceededError', 'requested', this, arguments);
    }
  }

  ObjectSetPrototypeOf(QuotaExceededError, DOMException);
  ObjectSetPrototypeOf(QuotaExceededError.prototype, DOMException.prototype);
  defineInterface(QuotaExceededError, 'QuotaExceededError', undefined);

  // ------------------------------------------------------------------
  // TextEncoder (Encoding Standard)
  // ------------------------------------------------------------------

  const textEncoders = new WeakSetCtor();

  class TextEncoder {
    static #is(value) {
      return WeakSetHas(textEncoders, value);
    }

    constructor() {
      const self = platformObject(new.target, TextEncoder.prototype);
      WeakSetAdd(textEncoders, self);
      return self;
    }

    get encoding() {
      if (!TextEncoder.#is(this)) {
        return notBranded('TextEncoder', 'encoding', this, arguments);
      }

      return 'utf-8';
    }

    encode(input = '') {
      if (!TextEncoder.#is(this)) {
        return notBranded('TextEncoder', 'encode', this, arguments);
      }

      // USVString: lone surrogates become U+FFFD in utf8Encode.
      return utf8Encode(`${input}`);
    }

    encodeInto(source, destination) {
      if (!TextEncoder.#is(this)) {
        return notBranded('TextEncoder', 'encodeInto', this, arguments);
      }

      requireArguments(arguments.length, 2, 'TextEncoder.encodeInto');
      const string = `${source}`;
      // Throws a TypeError unless `destination` is a Uint8Array.
      return utf8EncodeInto(string, destination);
    }
  }

  defineInterface(TextEncoder, 'TextEncoder', undefined);

  // ------------------------------------------------------------------
  // TextDecoder (Encoding Standard)
  // ------------------------------------------------------------------

  // encodingForLabel results below zero.
  const kLabelUnknown = -1;
  const kLabelReplacement = -2;

  // TextDecoder -> { encoding, name, fatal, ignoreBOM, stripBOM (UTF-8 or
  // UTF-16, and ignoreBOM is false), doNotFlush, bomSeen, pending (bytes of
  // an incomplete sequence, a Uint8Array) }.
  const textDecoders = new WeakMapCtor();

  class TextDecoder {

    constructor(label = undefined, options = undefined) {
      label = label === undefined ? 'utf-8' : `${label}`;
      const dictionary = toDictionary(options, 'TextDecoder constructor');
      const fatal = dictionary === undefined ? false : !!dictionary.fatal;
      const ignoreBOM = dictionary === undefined ? false : !!dictionary.ignoreBOM;
      const encoding = encodingForLabel(label);

      if (encoding < 0) {
        throw rangeError(
          encoding === kLabelUnknown || encoding === kLabelReplacement
            ? `TextDecoder constructor: '${label}' is not a supported encoding label.`
            : `TextDecoder constructor: Forge does not decode the encoding of '${label}' yet ` +
              `(see WinterTC.md).`);
      }

      const name = encodingName(encoding);
      const self = platformObject(new.target, TextDecoder.prototype);
      WeakMapSet(textDecoders, self, {
        __proto__: null,
        encoding,
        name,
        fatal,
        ignoreBOM,
        stripBOM: !ignoreBOM && (name === 'utf-8' || name === 'utf-16le' || name === 'utf-16be'),
        doNotFlush: false,
        bomSeen: false,
        pending: undefined,
      });
      return self;
    }

    get encoding() {
      const state = WeakMapGet(textDecoders, this);
      return state !== undefined ? state.name : notBranded('TextDecoder', 'encoding', this, arguments);
    }

    get fatal() {
      const state = WeakMapGet(textDecoders, this);
      return state !== undefined ? state.fatal : notBranded('TextDecoder', 'fatal', this, arguments);
    }

    get ignoreBOM() {
      const state = WeakMapGet(textDecoders, this);
      return state !== undefined ? state.ignoreBOM : notBranded('TextDecoder', 'ignoreBOM', this, arguments);
    }

    decode(input = undefined, options = undefined) {
      const state = WeakMapGet(textDecoders, this);

      if (state === undefined) {
        return notBranded('TextDecoder', 'decode', this, arguments);
      }

      if (input !== undefined && !isBufferSource(input)) {
        throw typeError('TextDecoder.decode: the input is not an ArrayBuffer or an ' +
                        'ArrayBufferView.');
      }

      const dictionary = toDictionary(options, 'TextDecoder.decode');
      const stream = dictionary === undefined ? false : !!dictionary.stream;

      if (!state.doNotFlush) {
        state.pending = undefined;
        state.bomSeen = false;
      }

      state.doNotFlush = stream;
      const result = nativeDecode(state.encoding, state.pending, input, state.fatal, !stream);

      if (result === null) {
        // A fatal error ends the stream: the next call starts afresh.
        state.pending = undefined;
        state.doNotFlush = false;
        state.bomSeen = false;
        throw typeError(`TextDecoder.decode: the data is not valid ${state.name}.`);
      }

      state.pending = result[1];
      let text = result[0];

      if (state.stripBOM && !state.bomSeen && text.length > 0) {
        state.bomSeen = true;

        if (text[0] === '\uFEFF') {
          text = StringPrototypeSlice(text, 1);
        }
      }

      return text;
    }
  }

  defineInterface(TextDecoder, 'TextDecoder', undefined);

  // ------------------------------------------------------------------
  // Phase 10.8: readable streams with default controllers.
  const readableStates = new WeakMapCtor();
  const defaultReaders = new WeakMapCtor();
  const defaultControllers = new WeakMapCtor();
  const streamIterators = new WeakMapCtor();
  const streamStrategies = new WeakMapCtor();
  const streamMax = Math.max;
  const streamIsFinite = Number.isFinite;
  const asyncIteratorSymbol = Symbol.asyncIterator;

  function streamPromise() {
    const request = { __proto__: null };
    request.promise = new PromiseCtor((resolve, reject) => {
      request.resolve = resolve;
      request.reject = reject;
    });
    return request;
  }

  // The Streams algorithms mark rejected monitoring promises as handled.
  async function observeRejection(promise) {
    try {
      await promise;
    } catch {
      // The original promise still rejects for an explicit consumer.
    }
  }

  function streamCallback(value, name) {
    if (value !== undefined && typeof value !== 'function') {
      throw typeError(`${name} must be a function.`);
    }
    return value;
  }

  function streamStrategy(strategy, fallback) {
    const options = toDictionary(strategy, 'Queuing strategy');
    const mark = options === undefined ? undefined : options.highWaterMark;
    const highWaterMark = mark === undefined ? fallback : +mark;
    const size = streamCallback(options === undefined ? undefined : options.size, 'size');
    if (!(highWaterMark >= 0)) {
      throw rangeError('Invalid high water mark.');
    }
    return { __proto__: null, highWaterMark, size };
  }

  function makeStrategy(name, size) {
    class Strategy {
      constructor(init) {
        const value = toDictionary(init, name);
        const mark = value === undefined ? undefined : value.highWaterMark;
        if (mark === undefined) {
          throw typeError('Expected highWaterMark.');
        }
        const self = platformObject(new.target, Strategy.prototype);
        WeakMapSet(streamStrategies, self, { __proto__: null, mark: +mark, name });
        return self;
      }

      get highWaterMark() {
        const state = WeakMapGet(streamStrategies, this);
        return state === undefined || state.name !== name
          ? notBranded(name, 'highWaterMark', this, arguments) : state.mark;
      }

      get size() {
        const state = WeakMapGet(streamStrategies, this);
        return state === undefined || state.name !== name
          ? notBranded(name, 'size', this, arguments) : size;
      }
    }
    ObjectDefineProperty(Strategy, 'name', { value: name, configurable: true });
    defineInterface(Strategy, name, undefined);
  }

  makeStrategy('CountQueuingStrategy', { size() { return 1; } }.size);
  makeStrategy('ByteLengthQueuingStrategy', { size(chunk) { return chunk.byteLength; } }.size);

  // FIFO with constant-time removal and no inherited numeric properties.
  function streamQueue() {
    return { __proto__: null, first: 0, length: 0 };
  }

  function queuePut(queue, item) {
    queue[queue.first + queue.length++] = item;
  }

  function queueTake(queue) {
    const item = queue[queue.first];
    delete queue[queue.first++];
    if (--queue.length === 0) {
      queue.first = 0;
    }
    return item;
  }

  function settleReads(state, failed, reason) {
    while (state.reads.length) {
      const request = queueTake(state.reads);
      if (failed) {
        request.reject(reason);
      } else {
        request.resolve({ value: undefined, done: true });
      }
    }
  }

  function endReadable(state, failed, reason) {
    if (state.status !== 'readable') {
      return;
    }
    invalidateRequest(state);
    state.status = failed ? 'errored' : 'closed';
    state.reason = reason;
    state.queue = streamQueue();
    state.total = 0;
    state.source = state.pull = state.cancel = state.size = undefined;
    if (state.reader !== undefined) {
      const closed = state.reader.closed;
      if (failed) {
        closed.reject(reason);
        observeRejection(closed.promise);
      } else {
        closed.resolve(undefined);
      }
    }
    settleReads(state, failed, reason);
  }

  async function pullReadable(state) {
    if (!state.started || state.closing || state.status !== 'readable' ||
        (!state.reads.length && state.mark <= state.total) || state.pull === undefined) {
      return;
    }
    if (state.pulling) {
      state.again = true;
      return;
    }
    state.pulling = true;
    try {
      await ReflectApply(state.pull, state.source, [state.controller]);
    } catch (error) {
      endReadable(state, true, error);
      return;
    }
    state.pulling = false;
    if (state.again) {
      state.again = false;
      pullReadable(state);
    }
  }

  async function startReadable(state, result) {
    try {
      await result;
      state.started = true;
      pullReadable(state);
    } catch (error) {
      endReadable(state, true, error);
    }
  }

  async function cancelReadable(state, reason) {
    state.disturbed = true;
    if (state.status === 'errored') {
      throw state.reason;
    }
    const { cancel, source } = state;
    endReadable(state, false, undefined);
    if (cancel !== undefined) {
      await ReflectApply(cancel, source, [reason]);
    }
  }

  function readChunk(reader) {
    return new PromiseCtor((resolve, reject) => {
      const state = reader.stream;
      if (state === undefined) {
        throw typeError('The reader has been released.');
      }
      state.disturbed = true;
      if (state.status === 'errored') {
        throw state.reason;
      }
      if (state.status === 'closed') {
        resolve({ value: undefined, done: true });
        return;
      }
      if (state.queue.length) {
        const item = queueTake(state.queue);
        state.total = state.queue.length ? streamMax(0, state.total - item.size) : 0;
        if (state.closing && !state.queue.length) {
          endReadable(state, false, undefined);
        } else {
          pullReadable(state);
        }
        resolve({ value: item.value, done: false });
      } else {
        if (state.allocate !== undefined) {
          const capacity = state.allocate;
          const range = { __proto__: null, buffer: new ArrayBufferCtor(capacity),
                          offset: 0, length: capacity, width: 1, ctor: Uint8ArrayCtor };
          queuePut(state.reads, { __proto__: null, range, capacity, byob: false,
                                  minimum: 1, filled: 0, resolve, reject });
        } else {
          queuePut(state.reads, { __proto__: null, resolve, reject });
        }
        pullReadable(state);
      }
    });
  }

  function releaseReader(reader) {
    const state = reader.stream;
    if (state === undefined) {
      return;
    }
    // A partially filled BYOB request belongs to the stream. Requeue
    // those bytes when a reader releases its lock before meeting min.
    const pending = state.reads[state.reads.first];
    if (pending !== undefined && pending.filled > 0) {
      const { buffer, offset } = pending.range;
      const view = new Uint8ArrayCtor(buffer, offset, pending.filled);
      queueBytes(state, new Uint8ArrayCtor(copyBufferSource(view)));
    }
    invalidateRequest(state);
    reader.stream = state.reader = undefined;
    const error = typeError('The reader has been released.');
    if (state.status !== 'readable') {
      reader.closed = streamPromise();
    }
    reader.closed.reject(error);
    observeRejection(reader.closed.promise);
    settleReads(state, true, error);
  }

  class ReadableStreamDefaultController {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get desiredSize() {
      const state = WeakMapGet(defaultControllers, this);
      if (state === undefined) {
        return notBranded('ReadableStreamDefaultController', 'desiredSize', this, arguments);
      }
      return state.status === 'errored' ? null : state.status === 'closed' ? 0 : state.mark - state.total;
    }

    close() {
      const state = WeakMapGet(defaultControllers, this);
      if (state === undefined) {
        return notBranded('ReadableStreamDefaultController', 'close', this, arguments);
      }
      if (state.status !== 'readable' || state.closing) {
        throw typeError('The stream cannot be closed.');
      }
      state.closing = true;
      if (!state.queue.length) {
        endReadable(state, false, undefined);
      }
    }

    enqueue(chunk = undefined) {
      const state = WeakMapGet(defaultControllers, this);
      if (state === undefined) {
        return notBranded('ReadableStreamDefaultController', 'enqueue', this, arguments);
      }
      if (state.status !== 'readable' || state.closing) {
        throw typeError('The stream cannot accept chunks.');
      }
      if (state.reads.length) {
        queueTake(state.reads).resolve({ value: chunk, done: false });
      } else {
        try {
          const size = state.size === undefined ? 1 : +ReflectApply(state.size, undefined, [chunk]);
          if (!streamIsFinite(size) || size < 0) {
            throw rangeError('Invalid chunk size.');
          }
          if (state.status !== 'readable' || state.closing) {
            return;
          }
          queuePut(state.queue, { __proto__: null, value: chunk, size });
          state.total += size;
        } catch (error) {
          endReadable(state, true, error);
          throw error;
        }
      }
      pullReadable(state);
    }

    error(reason = undefined) {
      const state = WeakMapGet(defaultControllers, this);
      if (state === undefined) {
        return notBranded('ReadableStreamDefaultController', 'error', this, arguments);
      }
      endReadable(state, true, reason);
    }
  }

  defineInterface(ReadableStreamDefaultController, 'ReadableStreamDefaultController', undefined);

  function attachReader(state, self, records) {
    const closed = streamPromise();
    const reader = { __proto__: null, stream: state, closed };
    WeakMapSet(records, self, reader);
    state.reader = reader;
    if (state.status === 'closed') {
      closed.resolve(undefined);
    } else if (state.status === 'errored') {
      closed.reject(state.reason);
      observeRejection(closed.promise);
    }
  }

  // Phase 10.8: byte queues and bring-your-own-buffer readers.
  const byteControllers = new WeakMapCtor();
  const byobReaders = new WeakMapCtor();
  const byobRequests = new WeakMapCtor();
  const moveBuffer = uncurryThis(ArrayBuffer.prototype.transferToFixedLength);
  const ArrayBufferCtor = ArrayBuffer;
  const streamDataView = DataView;
  const viewPrototype = ObjectGetPrototypeOf(Uint8ArrayCtor.prototype);
  const typedLength = uncurryThis(ObjectGetOwnPropertyDescriptor(viewPrototype, 'byteLength').get);
  const typedOffset = uncurryThis(ObjectGetOwnPropertyDescriptor(viewPrototype, 'byteOffset').get);
  const typedKind = uncurryThis(ObjectGetOwnPropertyDescriptor(viewPrototype, SymbolToStringTag).get);
  const setBytes = uncurryThis(viewPrototype.set);
  const dataLength = uncurryThis(ObjectGetOwnPropertyDescriptor(DataView.prototype, 'byteLength').get);
  const dataOffset = uncurryThis(ObjectGetOwnPropertyDescriptor(DataView.prototype, 'byteOffset').get);
  const dataBuffer = uncurryThis(ObjectGetOwnPropertyDescriptor(DataView.prototype, 'buffer').get);
  const byteViewKinds = {
    __proto__: null, Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array,
    Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array,
    Float16Array: global.Float16Array,
  };

  function byteRange(view) {
    const ctor = byteViewKinds[typedKind(view)];
    if (ctor === undefined) {
      return { __proto__: null, buffer: dataBuffer(view), offset: dataOffset(view),
               length: dataLength(view), ctor: streamDataView, width: 1 };
    }
    return { __proto__: null, buffer: typedArrayBuffer(view), offset: typedOffset(view),
             length: typedLength(view), ctor, width: ctor.BYTES_PER_ELEMENT };
  }

  function invalidateRequest(state) {
    if (state.request !== undefined) {
      WeakMapSet(byobRequests, state.request, null);
      state.request = undefined;
    }
  }

  function finishByteRead(state, done) {
    const read = queueTake(state.reads);
    const range = read.range;
    invalidateRequest(state);
    const value = done && !read.byob ? undefined
      : new range.ctor(range.buffer, range.offset, read.filled / range.width);
    read.resolve({ value, done });
  }

  function queueBytes(state, bytes) {
    const size = typedLength(bytes);
    queuePut(state.queue, { __proto__: null, value: bytes, size });
    state.total += size;
  }

  function drainBytes(state) {
    while (state.reads.length && state.queue.length) {
      const read = state.reads[state.reads.first];
      if (!read.byob) {
        const item = queueTake(state.queue);
        state.total -= item.size;
        invalidateRequest(state);
        queueTake(state.reads).resolve({ value: item.value, done: false });
        continue;
      }
      const range = read.range;
      let count = MathMin(state.total, range.length - read.filled);
      const available = read.filled + count;
      if (available >= read.minimum) {
        count -= available % range.width;
      }
      const target = new Uint8ArrayCtor(range.buffer, range.offset, range.length);
      while (count > 0) {
        const item = state.queue[state.queue.first];
        const size = MathMin(item.size, count);
        const buffer = typedArrayBuffer(item.value);
        const offset = typedOffset(item.value);
        setBytes(target, new Uint8ArrayCtor(buffer, offset, size), read.filled);
        read.filled += size;
        state.total -= size;
        count -= size;
        item.size -= size;
        if (item.size === 0) {
          queueTake(state.queue);
        } else {
          item.value = new Uint8ArrayCtor(buffer, offset + size, item.size);
        }
      }
      if (read.filled >= read.minimum) {
        finishByteRead(state, false);
      }
    }
    if (state.closing && !state.queue.length) {
      while (state.reads.length) {
        const read = state.reads[state.reads.first];
        if (read.range === undefined) {
          break;
        }
        if (read.filled % read.range.width !== 0) {
          const error = typeError('The stream ended with an incomplete element.');
          endReadable(state, true, error);
          throw error;
        }
        if (state.request !== undefined) {
          // A producer can acknowledge EOF by responding with zero bytes.
          const record = WeakMapGet(byobRequests, state.request);
          record.closed = true;
          record.state = record.read = undefined;
          state.request = undefined;
          read.range.buffer = moveBuffer(read.range.buffer);
        }
        finishByteRead(state, read.filled === 0);
      }
      endReadable(state, false, undefined);
    } else {
      pullReadable(state);
    }
  }

  function respondBytes(record, count, replacement) {
    if (record === null || record === undefined) {
      throw typeError('The BYOB request is no longer active.');
    }
    if (record.closed) {
      if (count !== 0) {
        throw typeError('Only a zero response is valid after close.');
      }
      WeakMapSet(byobRequests, record.request, null);
      return;
    }
    const { state, read } = record;
    const range = read.range;
    if (!count) {
      throw typeError('Expected a nonempty response.');
    }
    if (count > range.length - read.filled) {
      throw rangeError('The response exceeds the available space.');
    }
    if (replacement !== undefined && (replacement.offset !== range.offset + read.filled ||
        bufferLength(replacement.buffer) !== read.capacity)) {
      throw rangeError('The replacement view does not match the request.');
    }
    range.buffer = moveBuffer(replacement === undefined ? range.buffer : replacement.buffer);
    invalidateRequest(state);
    read.filled += count;
    if (read.filled >= read.minimum) {
      const remainder = read.filled % range.width;
      if (remainder) {
        read.filled -= remainder;
        const tail = new Uint8ArrayCtor(range.buffer, range.offset + read.filled, remainder);
        queueBytes(state, new Uint8ArrayCtor(copyBufferSource(tail)));
      }
      finishByteRead(state, false);
    }
    drainBytes(state);
  }

  class ReadableStreamBYOBRequest {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get view() {
      const record = WeakMapGet(byobRequests, this);
      if (record === undefined) {
        return notBranded('ReadableStreamBYOBRequest', 'view', this, arguments);
      }
      return record === null ? null : record.view;
    }

    respond(bytesWritten) {
      const count = toEnforcedUnsignedLongLong(bytesWritten, 'respond');
      respondBytes(WeakMapGet(byobRequests, this), count, undefined);
    }

    respondWithNewView(view) {
      const replacement = byteRange(view);
      respondBytes(WeakMapGet(byobRequests, this), replacement.length, replacement);
    }
  }

  defineInterface(ReadableStreamBYOBRequest, 'ReadableStreamBYOBRequest', undefined);

  class ReadableByteStreamController {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get desiredSize() {
      const state = WeakMapGet(byteControllers, this);
      if (state === undefined) {
        return notBranded('ReadableByteStreamController', 'desiredSize', this, arguments);
      }
      return state.status === 'errored' ? null : state.status === 'closed' ? 0 : state.mark - state.total;
    }

    get byobRequest() {
      const state = WeakMapGet(byteControllers, this);
      if (state === undefined) {
        return notBranded('ReadableByteStreamController', 'byobRequest', this, arguments);
      }
      const read = state.reads[state.reads.first];
      if (read === undefined || read.range === undefined) {
        return null;
      }
      if (state.request === undefined) {
        const { buffer, offset, length } = read.range;
        const view = new Uint8ArrayCtor(buffer, offset + read.filled, length - read.filled);
        const request = platformObject(undefined, ReadableStreamBYOBRequest.prototype);
        WeakMapSet(byobRequests, request, { __proto__: null, state, read, request, view, closed: false });
        state.request = request;
      }
      return state.request;
    }

    close() {
      const state = WeakMapGet(byteControllers, this);
      if (state === undefined || state.status !== 'readable' || state.closing) {
        throw typeError('The byte stream cannot be closed.');
      }
      state.closing = true;
      drainBytes(state);
    }

    enqueue(chunk) {
      const state = WeakMapGet(byteControllers, this);
      if (state === undefined || state.status !== 'readable' || state.closing) {
        throw typeError('The byte stream cannot accept chunks.');
      }
      const range = byteRange(chunk);
      if (!range.length) {
        throw typeError('Cannot enqueue an empty byte range.');
      }
      const bytes = new Uint8ArrayCtor(moveBuffer(range.buffer), range.offset, range.length);
      if (state.request !== undefined) {
        const target = state.reads[state.reads.first].range;
        target.buffer = moveBuffer(target.buffer);
        invalidateRequest(state);
      }
      queueBytes(state, bytes);
      drainBytes(state);
    }

    error(reason = undefined) {
      const state = WeakMapGet(byteControllers, this);
      if (state === undefined) {
        return notBranded('ReadableByteStreamController', 'error', this, arguments);
      }
      endReadable(state, true, reason);
    }
  }

  defineInterface(ReadableByteStreamController, 'ReadableByteStreamController', undefined);

  function readBytes(reader, view, options) {
    return new PromiseCtor((resolve, reject) => {
      const range = byteRange(view);
      if (!range.length) {
        throw typeError('Expected a nonempty buffer view.');
      }
      const dictionary = toDictionary(options, 'read');
      const min = dictionary === undefined ? undefined : dictionary.min;
      const count = min === undefined ? 1 : toEnforcedUnsignedLongLong(min, 'read');
      if (!count) {
        throw typeError('Minimum read size must be positive.');
      }
      if (count > range.length / range.width) {
        throw rangeError('Minimum exceeds the view capacity.');
      }
      const state = reader.stream;
      if (state === undefined) {
        throw typeError('The reader has been released.');
      }
      state.disturbed = true;
      if (state.status === 'errored') {
        throw state.reason;
      }
      const capacity = bufferLength(range.buffer);
      if (range.offset + range.length > capacity) {
        throw typeError('The view is no longer valid.');
      }
      range.buffer = moveBuffer(range.buffer);
      if (state.status === 'closed') {
        resolve({ value: new range.ctor(range.buffer, range.offset, 0), done: true });
        return;
      }
      queuePut(state.reads, {
        __proto__: null, range, capacity, byob: true, minimum: count * range.width,
        filled: 0, resolve, reject,
      });
      drainBytes(state);
    });
  }

  class ReadableStreamBYOBReader {
    constructor(stream) {
      const state = WeakMapGet(readableStates, stream);
      if (state === undefined || !state.bytes || state.reader !== undefined) {
        throw typeError('Expected an unlocked readable byte stream.');
      }
      const self = platformObject(new.target, ReadableStreamBYOBReader.prototype);
      attachReader(state, self, byobReaders);
      return self;
    }

    get closed() {
      const reader = WeakMapGet(byobReaders, this);
      return reader === undefined ? rejectedPromise(typeError('Invalid reader.')) : reader.closed.promise;
    }

    read(view, options = undefined) {
      const reader = WeakMapGet(byobReaders, this);
      return reader === undefined ? rejectedPromise(typeError('Invalid reader.')) : readBytes(reader, view, options);
    }

    async cancel(reason = undefined) {
      const reader = WeakMapGet(byobReaders, this);
      if (reader === undefined || reader.stream === undefined) {
        throw typeError('Expected an active reader.');
      }
      return cancelReadable(reader.stream, reason);
    }

    releaseLock() {
      const reader = WeakMapGet(byobReaders, this);
      if (reader === undefined) {
        throw typeError('Invalid reader.');
      }
      releaseReader(reader);
    }
  }

  defineInterface(ReadableStreamBYOBReader, 'ReadableStreamBYOBReader', undefined);
  const enqueueByteChunk = uncurryThis(ReadableByteStreamController.prototype.enqueue);
  const closeByteStream = uncurryThis(ReadableByteStreamController.prototype.close);

  class ReadableStreamDefaultReader {
    constructor(stream) {
      const state = WeakMapGet(readableStates, stream);
      if (state === undefined || state.reader !== undefined) {
        throw typeError('Expected an unlocked readable stream.');
      }
      const self = platformObject(new.target, ReadableStreamDefaultReader.prototype);
      attachReader(state, self, defaultReaders);
      return self;
    }

    get closed() {
      const reader = WeakMapGet(defaultReaders, this);
      if (reader === undefined) {
        return new PromiseCtor((resolve, reject) => reject(typeError('Invalid reader.')));
      }
      return reader.closed.promise;
    }

    read() {
      const reader = WeakMapGet(defaultReaders, this);
      return reader === undefined
        ? new PromiseCtor((resolve, reject) => reject(typeError('Invalid reader.')))
        : readChunk(reader);
    }

    async cancel(reason = undefined) {
      const reader = WeakMapGet(defaultReaders, this);
      if (reader === undefined || reader.stream === undefined) {
        throw typeError('Expected an active reader.');
      }
      return cancelReadable(reader.stream, reason);
    }

    releaseLock() {
      const reader = WeakMapGet(defaultReaders, this);
      if (reader === undefined) {
        return notBranded('ReadableStreamDefaultReader', 'releaseLock', this, arguments);
      }
      releaseReader(reader);
    }
  }

  defineInterface(ReadableStreamDefaultReader, 'ReadableStreamDefaultReader', undefined);

  async function iterateReadable(self, finish, value) {
    const state = WeakMapGet(streamIterators, self);
    if (state === undefined) {
      throw typeError('Invalid readable stream iterator.');
    }
    const previous = state.pending;
    const pending = streamPromise();
    state.pending = pending.promise;
    try {
      if (previous !== undefined) {
        await previous;
      }
      const reader = state.reader;
      if (reader.stream === undefined) {
        return { value: finish ? value : undefined, done: true };
      }
      if (finish) {
        const cancelled = state.preventCancel ? undefined : cancelReadable(reader.stream, value);
        releaseReader(reader);
        await cancelled;
        return { value, done: true };
      }
      try {
        const result = await readChunk(reader);
        if (result.done) {
          releaseReader(reader);
        }
        return result;
      } catch (error) {
        releaseReader(reader);
        throw error;
      }
    } finally {
      pending.resolve(undefined);
      if (state.pending === pending.promise) {
        state.pending = undefined;
      }
    }
  }

  const readableIterator = {
    next() { return iterateReadable(this, false, undefined); },
    return(value = undefined) { return iterateReadable(this, true, value); },
    [asyncIteratorSymbol]() { return this; },
  };

  class ReadableStream {
    constructor(underlyingSource = undefined, strategy = undefined) {
      const source = toDictionary(underlyingSource, 'ReadableStream') ?? ObjectCreate(null);
      const allocation = source.autoAllocateChunkSize;
      const chunkSize = allocation === undefined ? undefined
        : toEnforcedUnsignedLongLong(allocation, 'autoAllocateChunkSize');
      const cancel = streamCallback(source.cancel, 'cancel');
      const pull = streamCallback(source.pull, 'pull');
      const start = streamCallback(source.start, 'start');
      const type = source.type;
      const bytes = type !== undefined;
      if (bytes && `${type}` !== 'bytes') {
        throw typeError('Unknown readable stream type.');
      }
      const { highWaterMark, size } = streamStrategy(strategy, bytes ? 0 : 1);
      if (bytes && (size !== undefined || chunkSize === 0)) {
        throw rangeError('Invalid byte stream strategy or allocation size.');
      }
      const self = platformObject(new.target, ReadableStream.prototype);
      const controller = platformObject(undefined, bytes ? ReadableByteStreamController.prototype
                                                         : ReadableStreamDefaultController.prototype);
      const state = {
        __proto__: null, source, controller, cancel, pull, size, mark: highWaterMark,
        bytes, allocate: bytes ? chunkSize : undefined, request: undefined,
        queue: streamQueue(), reads: streamQueue(), total: 0, reader: undefined,
        status: 'readable', disturbed: false, started: false, closing: false, pulling: false, again: false,
      };
      WeakMapSet(readableStates, self, state);
      WeakMapSet(bytes ? byteControllers : defaultControllers, controller, state);
      startReadable(state, start === undefined ? undefined : ReflectApply(start, source, [controller]));
      return self;
    }

    get locked() {
      const state = WeakMapGet(readableStates, this);
      return state === undefined ? notBranded('ReadableStream', 'locked', this, arguments)
                                 : state.reader !== undefined;
    }

    getReader(options = undefined) {
      if (WeakMapGet(readableStates, this) === undefined) {
        return notBranded('ReadableStream', 'getReader', this, arguments);
      }
      const dictionary = toDictionary(options, 'getReader');
      const mode = dictionary === undefined ? undefined : dictionary.mode;
      if (mode !== undefined) {
        if (`${mode}` !== 'byob') {
          throw typeError('Unknown reader mode.');
        }
        return new ReadableStreamBYOBReader(this);
      }
      return new ReadableStreamDefaultReader(this);
    }

    async cancel(reason = undefined) {
      const state = WeakMapGet(readableStates, this);
      if (state === undefined || state.reader !== undefined) {
        throw typeError('Expected an unlocked readable stream.');
      }
      return cancelReadable(state, reason);
    }

    static from(iterable) {
      if (iterable === undefined || iterable === null) {
        throw typeError('Expected an iterable.');
      }
      let method = iterable[asyncIteratorSymbol];
      const sync = method === undefined || method === null;
      if (sync) {
        method = iterable[SymbolIterator];
      }
      const iterator = ReflectApply(method, iterable, []);
      if (!isObject(iterator)) {
        throw typeError('Expected an iterator.');
      }
      const next = iterator.next;
      let active = true;
      return new ReadableStream({
        __proto__: null,
        async pull(controller) {
          const step = ReflectApply(next, iterator, []);
          const result = sync ? step : await step;
          if (!isObject(result)) {
            throw typeError('Expected an iterator result.');
          }
          const done = !!result.done;
          const value = sync ? await result.value : done ? undefined : result.value;
          if (!active) {
            return;
          }
          if (done) {
            active = false;
            closeReadable(controller);
          } else {
            enqueueReadable(controller, value);
          }
        },
        async cancel(reason) {
          active = false;
          const finish = iterator.return;
          if (finish !== undefined && finish !== null) {
            const step = ReflectApply(finish, iterator, [reason]);
            const result = sync ? step : await step;
            if (!isObject(result)) {
              throw typeError('Expected an iterator result.');
            }
            if (sync) {
              await result.value;
            }
          }
        },
      }, { __proto__: null, highWaterMark: 0 });
    }

    tee() {
      if (WeakMapGet(readableStates, this) === undefined) {
        return notBranded('ReadableStream', 'tee', this, arguments);
      }
      const reader = WeakMapGet(defaultReaders, new ReadableStreamDefaultReader(this));
      const bytes = reader.stream.bytes;
      const cancelled = [false, false];
      const reasons = [undefined, undefined];
      const branches = [undefined, undefined];
      const completion = streamPromise();
      let reading = false;
      let again = false;
      let ended = false;

      function finish(failed, reason) {
        if (ended) {
          return;
        }
        ended = true;
        for (let i = 0; i < 2; i++) {
          if (!cancelled[i]) {
            if (failed) {
              endReadable(WeakMapGet(bytes ? byteControllers : defaultControllers, branches[i]), true, reason);
            } else {
              (bytes ? closeByteStream : closeReadable)(branches[i]);
            }
          }
        }
        completion.resolve(undefined);
      }

      async function pull() {
        if (reading) {
          again = true;
          return;
        }
        reading = true;
        try {
          do {
            again = false;
            const result = await readChunk(reader);
            if (ended) {
              return;
            }
            if (result.done) {
              finish(false);
              return;
            }
            // Both default branches receive the very same chunk.
            again = false;
            for (let i = 0; i < 2; i++) {
              if (!cancelled[i]) {
                if (bytes) {
                  // The first transfer detaches its input. Give each branch
                  // separate storage before transferring ownership.
                  const chunk = i === 0 && !cancelled[1]
                    ? new Uint8ArrayCtor(copyBufferSource(result.value)) : result.value;
                  enqueueByteChunk(branches[i], chunk);
                } else {
                  enqueueReadable(branches[i], result.value);
                }
              }
            }
          } while (again && !ended);
        } catch (error) {
          finish(true, error);
        } finally {
          reading = false;
        }
      }

      function branch(index) {
        return new ReadableStream({
          __proto__: null,
          type: bytes ? 'bytes' : undefined,
          start(controller) { branches[index] = controller; },
          pull,
          cancel(reason) {
            cancelled[index] = true;
            reasons[index] = reason;
            if (cancelled[1 - index]) {
              ended = true;
              completion.resolve(cancelReadable(reader.stream, reasons));
            }
            return completion.promise;
          },
        });
      }

      const pair = [branch(0), branch(1)];
      // Errors must reach both branches even when neither has demand.
      (async () => {
        try {
          await reader.closed.promise;
          if (!reading) {
            finish(false);
          }
        } catch (error) {
          finish(true, error);
        }
      })();
      return pair;
    }

    async pipeTo(destination, options = undefined) {
      return beginPipe(this, destination, options);
    }

    pipeThrough(transform, options = undefined) {
      if (!isObject(transform)) {
        throw typeError('Expected a readable/writable pair.');
      }
      const readable = transform.readable;
      const writable = transform.writable;
      if (WeakMapGet(readableStates, readable) === undefined) {
        throw typeError('Expected a readable stream.');
      }
      observeRejection(beginPipe(this, writable, options));
      return readable;
    }

    values(options = undefined) {
      if (WeakMapGet(readableStates, this) === undefined) {
        return notBranded('ReadableStream', 'values', this, arguments);
      }
      const dictionary = toDictionary(options, 'values');
      const preventCancel = dictionary !== undefined && !!dictionary.preventCancel;
      const iterator = platformObject(undefined, readableIterator);
      const reader = new ReadableStreamDefaultReader(this);
      WeakMapSet(streamIterators, iterator, {
        __proto__: null, reader: WeakMapGet(defaultReaders, reader), preventCancel, pending: undefined,
      });
      return iterator;
    }
  }

  ObjectDefineProperty(ReadableStream.prototype, asyncIteratorSymbol, {
    value: ReadableStream.prototype.values, configurable: true, writable: true,
  });
  defineInterface(ReadableStream, 'ReadableStream', undefined);

  const enqueueReadable = uncurryThis(ReadableStreamDefaultController.prototype.enqueue);
  const closeReadable = uncurryThis(ReadableStreamDefaultController.prototype.close);

  // Blob and File (File API)
  // ------------------------------------------------------------------

  // Object URLs retain a Blob until revocation or realm teardown.
  let bodyBlobFromBytes;
  let serializeBlob;
  let deserializeBlob;
  const blobs = new WeakMapCtor();
  // File -> { name, lastModified }. Every File also has a Blob record.
  const files = new WeakMapCtor();
  const formDataRecords = new WeakMapCtor();
  const blobUrls = new MapCtor();

  {
    const StringPrototypeCharCodeAt = uncurryThis(String.prototype.charCodeAt);
    const DateNow = Date.now;
    const MathMax = Math.max;
    const MathFloor = Math.floor;
    const NumberIsFinite = Number.isFinite;
    const BigIntCtor = BigInt;
    const BigIntAsIntN = BigInt.asIntN;
    const NumberCtor = Number;
    const TypedArrayPrototype = ObjectGetPrototypeOf(Uint8ArrayCtor.prototype);
    const TypedArrayByteLength = uncurryThis(
      ObjectGetOwnPropertyDescriptor(TypedArrayPrototype, 'byteLength').get);
    const TypedArrayBuffer = uncurryThis(
      ObjectGetOwnPropertyDescriptor(TypedArrayPrototype, 'buffer').get);
    const TypedArrayByteOffset = uncurryThis(
      ObjectGetOwnPropertyDescriptor(TypedArrayPrototype, 'byteOffset').get);
    const TypedArraySet = uncurryThis(TypedArrayPrototype.set);
    const utf8Encoding = encodingForLabel('utf-8');

    function normalizeBlobType(value) {
      const type = `${value}`;

      for (let i = 0; i < type.length; i++) {
        const code = StringPrototypeCharCodeAt(type, i);

        if (code < 0x20 || code > 0x7e) {
          return '';
        }
      }

      return StringPrototypeToLowerCase(type);
    }

    // WebIDL long long: truncate, reduce modulo 2^64, then interpret
    // the result as a signed integer.
    function toBlobLongLong(value) {
      const number = +value;

      if (!NumberIsFinite(number) || number === 0) {
        return 0;
      }

      return NumberCtor(BigIntAsIntN(64, BigIntCtor(MathTrunc(number))));
    }

    // WebIDL [Clamp] long long uses round-to-nearest, ties-to-even.
    // Values beyond the safe integer range are already outside every
    // byte range representable by this implementation.
    function blobSliceOffset(value, size) {
      const number = +value;

      if (number !== number || number <= -size) {
        return 0;
      }

      if (number >= size) {
        return size;
      }

      const lower = MathFloor(number);
      const fraction = number - lower;
      const offset = fraction > 0.5 || (fraction === 0.5 && lower % 2 !== 0)
        ? lower + 1
        : lower;

      return offset < 0 ? size + offset : offset;
    }

    // Forge's Windows native line ending is CRLF. Convert each string
    // part separately, treating an existing CRLF as a single newline.
    function nativeBlobEndings(string) {
      let result = '';
      let start = 0;

      for (let i = 0; i < string.length; i++) {
        const code = StringPrototypeCharCodeAt(string, i);

        if (code !== 0x0d && code !== 0x0a) {
          continue;
        }

        if (code === 0x0d && StringPrototypeCharCodeAt(string, i + 1) === 0x0a) {
          i++;
          continue;
        }

        result += StringPrototypeSlice(string, start, i) + '\r\n';
        start = i + 1;
      }

      return start === 0 ? string : result + StringPrototypeSlice(string, start);
    }

    // Use explicit allocation and the intrinsic typed-array set operation.
    // Neither operation consults the source's constructor or @@species.
    function copyBlobBytes(bytes) {
      const copy = new Uint8ArrayCtor(TypedArrayByteLength(bytes));
      TypedArraySet(copy, bytes);
      return copy;
    }

    function copyBlobBufferSource(source) {
      const copy = copyBufferSource(source);

      // The native copy owns precisely the source's visible byte range.
      return new Uint8ArrayCtor(copy);
    }

    // A private forwarding operation lets another Forge compartment
    // recognize a Blob part without consulting its public properties.
    // Only an independent copy crosses the compartment boundary.
    members['Blob.copyBytes'] = function () {
      const state = WeakMapGet(blobs, this);
      return state === undefined ? undefined : copyBlobBytes(state.bytes);
    };

    function convertBlobPart(value) {
      if (isObject(value)) {
        const state = WeakMapGet(blobs, value);

        if (state !== undefined) {
          return state.bytes;
        }

        if (isBufferSource(value)) {
          return copyBlobBufferSource(value);
        }

        const result = { __proto__: null, value: undefined };
        const args = { __proto__: null, length: 0 };

        if (forward('Blob.copyBytes', value, args, result) &&
            result.value !== undefined) {
          return copyBlobBufferSource(result.value);
        }
      }

      return toUSVString(value);
    }

    // WebIDL sequence conversion consumes the supplied iterator. The
    // iterator and its results are user objects, so their prescribed
    // property accesses may run script.
    function convertBlobParts(value, where) {
      if (!isObject(value)) {
        throw typeError(`${where}: the parts argument is not an iterable object.`);
      }

      const parts = newList();
      for (const part of value) {
        listAppend(parts, convertBlobPart(part));
      }
      return parts;
    }

    function convertBlobOptions(options, where, isFile) {
      const dictionary = toDictionary(options, where);
      const rawEndings = dictionary === undefined ? undefined : dictionary.endings;
      const endings = rawEndings === undefined ? 'transparent' : `${rawEndings}`;

      if (endings !== 'transparent' && endings !== 'native') {
        throw typeError(`${where}: '${endings}' is not a valid EndingType.`);
      }

      const rawType = dictionary === undefined ? undefined : dictionary.type;
      const type = rawType === undefined ? '' : normalizeBlobType(rawType);
      let lastModified;

      // Dictionary members inherited from BlobPropertyBag are converted
      // before FilePropertyBag's own members.
      if (isFile) {
        const value = dictionary === undefined ? undefined : dictionary.lastModified;
        lastModified = value === undefined ? DateNow() : toBlobLongLong(value);
      }

      return { __proto__: null, endings, type, lastModified };
    }

    function processBlobParts(parts, endings) {
      let size = 0;

      for (let i = 0; i < parts.length; i++) {
        let part = parts[i];

        if (typeof part === 'string') {
          if (endings === 'native') {
            part = nativeBlobEndings(part);
          }

          part = utf8Encode(part);
          parts[i] = part;
        }

        const length = TypedArrayByteLength(part);

        if (length > 0x1fffffffffffff - size) {
          throw rangeError('Blob construction: the combined byte length is too large.');
        }

        size += length;
      }

      // A single part already owns immutable storage, either a private
      // encoding, a native snapshot, or another Blob's private bytes.
      if (parts.length === 1) {
        return parts[0];
      }

      const bytes = new Uint8ArrayCtor(size);
      let offset = 0;

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        TypedArraySet(bytes, part, offset);
        offset += TypedArrayByteLength(part);
      }

      return bytes;
    }

    function createBlob(newTarget, fallbackProto, bytes, type) {
      const self = platformObject(newTarget, fallbackProto);
      WeakMapSet(blobs, self, { __proto__: null, bytes, type });
      return self;
    }

    class Blob {
      constructor(blobParts = undefined, options = undefined) {
        const parts = blobParts === undefined
          ? { __proto__: null, length: 0 }
          : convertBlobParts(blobParts, 'Blob constructor');
        const settings = convertBlobOptions(options, 'Blob constructor', false);
        const bytes = processBlobParts(parts, settings.endings);

        return createBlob(new.target, Blob.prototype, bytes, settings.type);
      }

      get size() {
        const state = WeakMapGet(blobs, this);

        return state === undefined
          ? notBranded('Blob', 'size', this, arguments)
          : TypedArrayByteLength(state.bytes);
      }

      get type() {
        const state = WeakMapGet(blobs, this);

        return state === undefined
          ? notBranded('Blob', 'type', this, arguments)
          : state.type;
      }

      slice(start = 0, end = undefined, contentType = '') {
        const state = WeakMapGet(blobs, this);

        if (state === undefined) {
          return notBranded('Blob', 'slice', this, arguments);
        }

        const size = TypedArrayByteLength(state.bytes);
        const first = blobSliceOffset(start, size);
        const last = end === undefined ? size : blobSliceOffset(end, size);
        const type = normalizeBlobType(contentType);
        const length = MathMax(last - first, 0);
        // Slices share private, immutable storage. Respect nested offsets
        // without consulting Symbol.species or exposing the backing buffer.
        const bytes = new Uint8ArrayCtor(TypedArrayBuffer(state.bytes),
                                         TypedArrayByteOffset(state.bytes) + first, length);
        return createBlob(undefined, Blob.prototype, bytes, type);
      }

      stream() {
        const state = WeakMapGet(blobs, this);
        if (state === undefined) {
          return notBranded('Blob', 'stream', this, arguments);
        }
        const bytes = state.bytes;
        const length = TypedArrayByteLength(bytes);
        let offset = 0;
        return new ReadableStream({
          __proto__: null, type: 'bytes',
          pull(controller) {
            if (offset < length) {
              const count = MathMin(65536, length - offset);
              const view = new Uint8ArrayCtor(TypedArrayBuffer(bytes),
                                              TypedArrayByteOffset(bytes) + offset, count);
              offset += count;
              enqueueByteChunk(controller, copyBlobBytes(view));
            }
            if (offset === length) {
              closeByteStream(controller);
            }
          },
        });
      }

      async text() {
        const state = WeakMapGet(blobs, this);

        if (state === undefined) {
          return notBranded('Blob', 'text', this, arguments);
        }

        // UTF-8 decode with replacement, removing one leading BOM.
        const result = nativeDecode(utf8Encoding, undefined, state.bytes, false, true);
        const text = result[0];

        return text.length !== 0 && text[0] === '\uFEFF'
          ? StringPrototypeSlice(text, 1)
          : text;
      }

      async bytes() {
        const state = WeakMapGet(blobs, this);

        if (state === undefined) {
          return notBranded('Blob', 'bytes', this, arguments);
        }

        return copyBlobBytes(state.bytes);
      }

      async arrayBuffer() {
        const state = WeakMapGet(blobs, this);

        if (state === undefined) {
          return notBranded('Blob', 'arrayBuffer', this, arguments);
        }

        return TypedArrayBuffer(copyBlobBytes(state.bytes));
      }
    }

    defineInterface(Blob, 'Blob', undefined);

    class File extends Blob {
      constructor(fileBits, fileName, options = undefined) {
        requireArguments(arguments.length, 2, 'File constructor');

        const parts = convertBlobParts(fileBits, 'File constructor');
        const name = toUSVString(fileName);
        const settings = convertBlobOptions(options, 'File constructor', true);
        const bytes = processBlobParts(parts, settings.endings);

        // A derived constructor may return the platform object directly.
        // This avoids a second conversion of the already processed parts
        // and a dynamic lookup of the superclass constructor.
        const self = createBlob(new.target, File.prototype, bytes, settings.type);
        WeakMapSet(files, self, {
          __proto__: null,
          name,
          lastModified: settings.lastModified,
        });
        return self;
      }

      get name() {
        const state = WeakMapGet(files, this);

        return state === undefined
          ? notBranded('File', 'name', this, arguments)
          : state.name;
      }

      get lastModified() {
        const state = WeakMapGet(files, this);

        return state === undefined
          ? notBranded('File', 'lastModified', this, arguments)
          : state.lastModified;
      }
    }

    // These records never change after construction. Sharing them avoids a
    // byte copy and does not retain user properties on the original object.
    serializeBlob = (value) => {
      const blob = WeakMapGet(blobs, value);
      return blob === undefined ? undefined : { __proto__: null, blob, file: WeakMapGet(files, value) };
    };

    deserializeBlob = (entry) => {
      const proto = entry.file === undefined ? Blob.prototype : File.prototype;
      const value = createPlatformObject(proto, kPlatformObject);
      WeakMapSet(blobs, value, entry.blob);
      if (entry.file !== undefined) WeakMapSet(files, value, entry.file);
      return value;
    };

    // The body reader owns these bytes. Blob data stays private even if a
    // caller replaces Array.prototype[Symbol.iterator] or public constructors.
    bodyBlobFromBytes = (bytes, type, name = undefined) => {
      const proto = name === undefined ? Blob.prototype : File.prototype;
      const value = createBlob(undefined, proto, bytes, normalizeBlobType(type));
      if (name !== undefined) {
        WeakMapSet(files, value, { __proto__: null, name, lastModified: DateNow() });
      }
      return value;
    };

    defineInterface(File, 'File', undefined);

    // ------------------------------------------------------------------
    // FormData (XMLHttpRequest Standard)
    // ------------------------------------------------------------------

    // FormData -> live list of { name, value }, where value is a USVString
    // or a File. Entries and the list itself never escape to script.


    // FormData iterator -> { list, index, kind }.
    const formDataIterators = new WeakMapCtor();

    const kFormDataKeys = 0;
    const kFormDataValues = 1;
    const kFormDataEntries = 2;

    // Recognize Blob and File objects from another compartment without
    // reading public properties. Only a fresh metadata record crosses the
    // boundary. Blob.copyBytes supplies an independent snapshot if needed.
    members['Blob.formDataMetadata'] = function () {
      const blob = WeakMapGet(blobs, this);

      if (blob === undefined) {
        return undefined;
      }

      const file = WeakMapGet(files, this);

      return {
        __proto__: null,
        type: blob.type,
        lastModified: file === undefined ? undefined : file.lastModified,
      };
    };

    function formDataValue(value, filename, hasFilename, where) {
      const blob = WeakMapGet(blobs, value);
      let metadata;
      let lastModified;

      if (blob !== undefined) {
        const file = WeakMapGet(files, value);

        if (file !== undefined) {
          if (filename === undefined) {
            return value;
          }

          lastModified = file.lastModified;
        }
      } else if (isObject(value)) {
        const result = { __proto__: null, value: undefined };
        const args = { __proto__: null, length: 0 };

        if (forward('Blob.formDataMetadata', value, args, result)) {
          metadata = result.value;

          if (metadata !== undefined) {
            lastModified = metadata.lastModified;

            if (lastModified !== undefined && filename === undefined) {
              return value;
            }
          }
        }
      }

      if (blob === undefined && metadata === undefined) {
        if (hasFilename) {
          throw typeError(`${where}: the second argument is not a Blob.`);
        }

        return toUSVString(value);
      }

      const name = filename === undefined ? 'blob' : toUSVString(filename);
      let bytes;
      let type;

      if (blob !== undefined) {
        // Local Blob storage is private and immutable. A new File can
        // share it without copying or invoking the public constructor.
        bytes = blob.bytes;
        type = blob.type;
      } else {
        const result = { __proto__: null, value: undefined };
        const args = { __proto__: null, length: 0 };

        if (!forward('Blob.copyBytes', value, args, result) ||
            result.value === undefined) {
          throw typeError(`${where}: the Blob's bytes are unavailable.`);
        }

        bytes = copyBlobBufferSource(result.value);
        type = metadata.type;
      }

      const file = createBlob(undefined, File.prototype, bytes, type);
      WeakMapSet(files, file, {
        __proto__: null,
        name,
        lastModified: lastModified === undefined ? DateNow() : lastModified,
      });
      return file;
    }

    // Complete all observable conversions before modifying the list.
    // Conversion can itself run script that changes the same FormData.
    function createFormDataEntry(name, value, filename, count, where) {
      requireArguments(count, 2, where);

      const key = toUSVString(name);
      const entryValue = formDataValue(value, filename, count >= 3, where);

      return { __proto__: null, name: key, value: entryValue };
    }

    function findFormDataEntry(list, name) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].name === name) {
          return i;
        }
      }

      return -1;
    }

    // Compact in place so existing iterators retain the live list.
    // Clear trailing properties to release references to removed Files.
    function removeFormDataEntries(list, name, start) {
      let write = start;
      const length = list.length;

      for (let read = start; read < length; read++) {
        const entry = list[read];

        if (entry.name !== name) {
          if (write !== read) {
            list[write] = entry;
          }

          write++;
        }
      }

      for (let i = write; i < length; i++) {
        delete list[i];
      }

      list.length = write;
    }

    const formDataIteratorPrototype = ObjectCreate(IteratorPrototype);

    function newFormDataIterator(list, kind) {
      const self = platformObject(undefined, formDataIteratorPrototype);

      WeakMapSet(formDataIterators, self, {
        __proto__: null,
        list,
        index: 0,
        kind,
      });
      return self;
    }

    const formDataIteratorNext = {
      next() {
        const state = WeakMapGet(formDataIterators, this);

        if (state === undefined) {
          return notBranded('FormData Iterator', 'next', this, arguments);
        }

        const list = state.list;

        if (list === null || state.index >= list.length) {
          state.list = null;
          return { value: undefined, done: true };
        }

        const entry = list[state.index++];
        let value;

        if (state.kind === kFormDataKeys) {
          value = entry.name;
        } else if (state.kind === kFormDataValues) {
          value = entry.value;
        } else {
          value = [entry.name, entry.value];
        }

        return { value, done: false };
      },
    }.next;

    members['FormData Iterator.next'] = formDataIteratorNext;

    ObjectDefineProperty(formDataIteratorPrototype, 'next', {
      __proto__: null,
      value: formDataIteratorNext,
      writable: true,
      enumerable: true,
      configurable: true,
    });

    ObjectDefineProperty(formDataIteratorPrototype, SymbolToStringTag, {
      __proto__: null,
      value: 'FormData Iterator',
      writable: false,
      enumerable: false,
      configurable: true,
    });

    class FormData {
      constructor(form = undefined) {
        // Forge has no HTMLFormElement or DOM-backed entry construction.
        if (form !== undefined) {
          throw typeError('FormData constructor: the first argument is not an HTMLFormElement.');
        }

        const self = platformObject(new.target, FormData.prototype);
        WeakMapSet(formDataRecords, self, newList());
        return self;
      }

      append(name, value, filename = undefined) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'append', this, arguments);
        }

        const entry = createFormDataEntry(
          name, value, filename, arguments.length, 'FormData.append');

        listAppend(list, entry);
      }

      delete(name) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'delete', this, arguments);
        }

        requireArguments(arguments.length, 1, 'FormData.delete');
        removeFormDataEntries(list, toUSVString(name), 0);
      }

      get(name) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'get', this, arguments);
        }

        requireArguments(arguments.length, 1, 'FormData.get');

        const index = findFormDataEntry(list, toUSVString(name));
        return index === -1 ? null : list[index].value;
      }

      getAll(name) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'getAll', this, arguments);
        }

        requireArguments(arguments.length, 1, 'FormData.getAll');

        const key = toUSVString(name);
        const values = [];

        for (let i = 0; i < list.length; i++) {
          const entry = list[i];

          if (entry.name === key) {
            // Define an own data property directly. Assignment or push
            // could invoke an indexed setter on Array.prototype.
            ObjectDefineProperty(values, values.length, {
              __proto__: null,
              value: entry.value,
              writable: true,
              enumerable: true,
              configurable: true,
            });
          }
        }

        return values;
      }

      has(name) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'has', this, arguments);
        }

        requireArguments(arguments.length, 1, 'FormData.has');
        return findFormDataEntry(list, toUSVString(name)) !== -1;
      }

      set(name, value, filename = undefined) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'set', this, arguments);
        }

        const entry = createFormDataEntry(
          name, value, filename, arguments.length, 'FormData.set');
        const index = findFormDataEntry(list, entry.name);

        if (index === -1) {
          listAppend(list, entry);
          return;
        }

        list[index] = entry;
        removeFormDataEntries(list, entry.name, index + 1);
      }

      entries() {
        const list = WeakMapGet(formDataRecords, this);

        return list === undefined
          ? notBranded('FormData', 'entries', this, arguments)
          : newFormDataIterator(list, kFormDataEntries);
      }

      keys() {
        const list = WeakMapGet(formDataRecords, this);

        return list === undefined
          ? notBranded('FormData', 'keys', this, arguments)
          : newFormDataIterator(list, kFormDataKeys);
      }

      values() {
        const list = WeakMapGet(formDataRecords, this);

        return list === undefined
          ? notBranded('FormData', 'values', this, arguments)
          : newFormDataIterator(list, kFormDataValues);
      }

      forEach(callback, thisArg = undefined) {
        const list = WeakMapGet(formDataRecords, this);

        if (list === undefined) {
          return notBranded('FormData', 'forEach', this, arguments);
        }

        requireArguments(arguments.length, 1, 'FormData.forEach');

        if (typeof callback !== 'function') {
          throw typeError('FormData.forEach: the callback is not a function.');
        }

        // Read the current length and entry on every iteration. Changes
        // made by the callback are visible at the next numeric position.
        for (let i = 0; i < list.length; i++) {
          const entry = list[i];
          ReflectApply(callback, thisArg, [entry.value, entry.name, this]);
        }
      }
    }

    ObjectDefineProperty(FormData.prototype, SymbolIterator, {
      __proto__: null,
      value: FormData.prototype.entries,
      writable: true,
      enumerable: false,
      configurable: true,
    });

    defineInterface(FormData, 'FormData', undefined);
  }

  // Fetch Standard: standalone Headers with no request or response guard.
  {
    const MapHas = uncurryThis(Map.prototype.has);
    const MapForEach = uncurryThis(Map.prototype.forEach);
    const ArraySort = uncurryThis(Array.prototype.sort);
    const StringCtor = String;
    const StringCharCodeAt = uncurryThis(String.prototype.charCodeAt);

    const headersSlots = new WeakMapCtor();
    const iteratorSlots = new WeakMapCtor();

    function byteString(value) {
      if (typeof value === "symbol")
        throw typeError("Cannot convert a Symbol to a ByteString");
      const string = StringCtor(value);
      for (let i = 0; i < string.length; ++i) {
        if (StringCharCodeAt(string, i) > 255)
          throw typeError("Value is outside the ByteString range");
      }
      return string;
    }

    function tokenCharacter(c) {
      return (c >= 48 && c <= 57) ||
        (c >= 65 && c <= 90) ||
        (c >= 97 && c <= 122) ||
        c === 33 || c === 35 || c === 36 || c === 37 ||
        c === 38 || c === 39 || c === 42 || c === 43 ||
        c === 45 || c === 46 || c === 94 || c === 95 ||
        c === 96 || c === 124 || c === 126;
    }

    function normalizeName(name) {
      if (name.length === 0)
        throw typeError("Invalid header name");
      for (let i = 0; i < name.length; ++i) {
        if (!tokenCharacter(StringCharCodeAt(name, i)))
          throw typeError("Invalid header name");
      }
      return StringPrototypeToLowerCase(name);
    }

    function httpWhitespace(c) {
      return c === 9 || c === 10 || c === 13 || c === 32;
    }

    function normalizeValue(value) {
      let first = 0;
      let last = value.length;
      while (first < last && httpWhitespace(StringCharCodeAt(value, first)))
        ++first;
      while (last > first && httpWhitespace(StringCharCodeAt(value, last - 1)))
        --last;
      for (let i = first; i < last; ++i) {
        const c = StringCharCodeAt(value, i);
        if (c === 0 || c === 10 || c === 13)
          throw typeError("Invalid header value");
      }
      return StringPrototypeSlice(value, first, last);
    }

    function storeHeader(state, rawName, rawValue, replace) {
      const name = normalizeName(rawName);
      const value = normalizeValue(rawValue);
      if (state.immutable) throw typeError('Headers are immutable.');
      let entry = MapGet(state.map, name);
      if (replace || entry === undefined) {
        entry = { combined: value, cookies: undefined };
        if (name === "set-cookie") {
          entry.cookies = newList();
          listAppend(entry.cookies, value);
        }
        MapSet(state.map, name, entry);
      } else {
        entry.combined += ", " + value;
        if (entry.cookies !== undefined)
          listAppend(entry.cookies, value);
      }
      state.cache = undefined;
    }

    function convertHeaderPair(item) {
      if (!isObject(item)) {
        throw typeError('Header pair must be an iterable object.');
      }
      const method = item[SymbolIterator];
      if (typeof method !== 'function') {
        throw typeError('Header pair must be iterable.');
      }
      return iterateToList(item, method, 'Headers pair', byteString);
    }

    function convertInit(init) {
      if (!isObject(init)) {
        throw typeError('Headers initializer must be an object.');
      }
      const method = init[SymbolIterator];
      if (method !== undefined && method !== null) {
        if (typeof method !== 'function') {
          throw typeError('Headers initializer is not iterable.');
        }
        return iterateToList(init, method, 'Headers', convertHeaderPair);
      }

      const pairs = newList();
      const keys = ReflectOwnKeys(init);
      for (let i = 0; i < keys.length; ++i) {
        const key = keys[i];
        const desc = ReflectGetOwnPropertyDescriptor(init, key);
        if (desc !== undefined && desc.enumerable) {
          listAppend(pairs, [byteString(key), byteString(init[key])]);
        }
      }
      return pairs;
    }

    function compareNames(a, b) {
      return a < b ? -1 : a > b ? 1 : 0;
    }

    // Reuse sorted rows until a mutation. Each iterator retains its own
    // position and sees the new rows on its next step.
    function sortedHeaders(state) {
      if (state.cache !== undefined)
        return state.cache;

      const names = newList();
      MapForEach(state.map, (_, name) => listAppend(names, name));
      ArraySort(names, compareNames);

      const rows = newList();
      for (let i = 0; i < names.length; ++i) {
        const name = names[i];
        const entry = MapGet(state.map, name);
        if (entry.cookies === undefined) {
          listAppend(rows, [name, entry.combined]);
        } else {
          for (let j = 0; j < entry.cookies.length; ++j)
            listAppend(rows, [name, entry.cookies[j]]);
        }
      }
      state.cache = rows;
      return rows;
    }

    const headersIteratorPrototype = ObjectCreate(IteratorPrototype);
    ObjectDefineProperty(headersIteratorPrototype, "next", {
      __proto__: null,
      configurable: true,
      writable: true,
      value: {
        next() {
          const cursor = WeakMapGet(iteratorSlots, this);
          if (cursor === undefined)
            return notBranded('Headers Iterator', 'next', this, arguments);
          // Web IDL pair iterators recheck the live list even after done.
          const rows = sortedHeaders(cursor.state);
          if (cursor.index < rows.length) {
            const row = rows[cursor.index++];
            const value = cursor.kind === 0 ? row[0] :
              cursor.kind === 1 ? row[1] : [row[0], row[1]];
            return { value, done: false };
          }
          return { value: undefined, done: true };
        }
      }.next
    });
    members['Headers Iterator.next'] = headersIteratorPrototype.next;
    ObjectDefineProperty(headersIteratorPrototype, SymbolToStringTag, {
      __proto__: null,
      configurable: true,
      value: "Headers Iterator"
    });

    function createIterator(state, kind) {
      const iterator = platformObject(undefined, headersIteratorPrototype);
      WeakMapSet(iteratorSlots, iterator, { state, kind, index: 0 });
      return iterator;
    }

    class Headers {
      constructor(init = undefined) {
        const pairs = init === undefined ? undefined : convertInit(init);
        const self = platformObject(new.target, Headers.prototype);
        const state = { __proto__: null, map: new MapCtor(), cache: undefined, immutable: false };
        if (pairs !== undefined) {
          for (let i = 0; i < pairs.length; ++i) {
            const pair = pairs[i];
            if (pair.length !== 2)
              throw typeError("Header pair must contain exactly two items");
            storeHeader(state, pair[0], pair[1], false);
          }
        }
        WeakMapSet(headersSlots, self, state);
        return self;
      }

      append(name, value) {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'append', this, arguments);
        }
        requireArguments(arguments.length, 2, "Headers.append");
        storeHeader(state, byteString(name), byteString(value), false);
      }

      set(name, value) {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'set', this, arguments);
        }
        requireArguments(arguments.length, 2, "Headers.set");
        storeHeader(state, byteString(name), byteString(value), true);
      }

      get(name) {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'get', this, arguments);
        }
        requireArguments(arguments.length, 1, "Headers.get");
        const entry = MapGet(state.map, normalizeName(byteString(name)));
        return entry === undefined ? null : entry.combined;
      }

      has(name) {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'has', this, arguments);
        }
        requireArguments(arguments.length, 1, "Headers.has");
        return MapHas(state.map, normalizeName(byteString(name)));
      }

      delete(name) {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'delete', this, arguments);
        }
        requireArguments(arguments.length, 1, "Headers.delete");
        const key = normalizeName(byteString(name));
        if (state.immutable) throw typeError('Headers are immutable.');
        if (MapDelete(state.map, key))
          state.cache = undefined;
      }

      getSetCookie() {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'getSetCookie', this, arguments);
        }
        const entry = MapGet(state.map, "set-cookie");
        const result = [];
        if (entry !== undefined) {
          for (let i = 0; i < entry.cookies.length; ++i) {
            ObjectDefineProperty(result, i, {
              __proto__: null,
              value: entry.cookies[i],
              writable: true,
              enumerable: true,
              configurable: true
            });
          }
        }
        return result;
      }

      entries() {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'entries', this, arguments);
        }
        return createIterator(state, 2);
      }

      keys() {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'keys', this, arguments);
        }
        return createIterator(state, 0);
      }

      values() {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'values', this, arguments);
        }
        return createIterator(state, 1);
      }

      forEach(callback, thisArg = undefined) {
        const state = WeakMapGet(headersSlots, this);
        if (state === undefined) {
          return notBranded('Headers', 'forEach', this, arguments);
        }
        requireArguments(arguments.length, 1, "Headers.forEach");
        if (typeof callback !== "function")
          throw typeError("Headers.forEach callback must be callable");
        for (let i = 0; ; ++i) {
          const rows = sortedHeaders(state);
          if (i >= rows.length)
            return;
          ReflectApply(callback, thisArg, [rows[i][1], rows[i][0], this]);
        }
      }
    }

    ObjectDefineProperty(Headers.prototype, SymbolIterator, {
      __proto__: null,
      value: Headers.prototype.entries,
      writable: true,
      configurable: true
    });

    defineInterface(Headers, 'Headers', undefined);

    const BodyBlob = global.Blob;
    const BodyFormData = global.FormData;
    const bodyBlobStream = uncurryThis(BodyBlob.prototype.stream);
    const bodyFormAppend = uncurryThis(BodyFormData.prototype.append);
    const bodyHeaderGet = uncurryThis(Headers.prototype.get);
    const bodyTee = uncurryThis(ReadableStream.prototype.tee);
    const bodyRead = uncurryThis(ReadableStreamDefaultReader.prototype.read);
    const bodySet = uncurryThis(Uint8ArrayCtor.prototype.set);
    const bodyIndexOf = uncurryThis(String.prototype.indexOf);

    function bodyUnusable(stream) {
      if (stream === null) return false;
      const state = WeakMapGet(readableStates, stream);
      return state.reader !== undefined || state.disturbed;
    }

    // Snapshot the field list and immutable file slices at construction.
    // Only the current output chunk is copied out of private Blob storage.
    function encodeMultipart(entries) {
      const boundary = "----ForgeFormBoundary" + createUuid(cryptoObject);
      const parts = newList();

      function normalize(text, disposition, filename) {
        let result = "";
        let start = 0;
        const length = text.length;
        for (let i = 0; i < length; ++i) {
          const code = StringCharCodeAt(text, i);
          if (code === 13 || code === 10) {
            result += StringPrototypeSlice(text, start, i);
            if (filename) {
              result += code === 13 ? "%0D" : "%0A";
            } else {
              if (code === 13 && i + 1 < length &&
                StringCharCodeAt(text, i + 1) === 10) {
                ++i;
              }
              result += disposition ? "%0D%0A" : "\r\n";
            }
            start = i + 1;
          } else if (disposition && code === 34) {
            result += StringPrototypeSlice(text, start, i) + "%22";
            start = i + 1;
          }
        }
        return start === 0 ? text : result + StringPrototypeSlice(text, start);
      }

      function append(bytes) {
        if (typedLength(bytes) !== 0) {
          listAppend(parts, bytes);
        }
      }

      const count = entries.length;
      for (let i = 0; i < count; ++i) {
        const entry = entries[i];
        const value = entry.value;
        let header = "--" + boundary +
          "\r\nContent-Disposition: form-data; name=\"" +
          normalize(entry.name, true, false) + "\"";

        if (typeof value === "string") {
          append(utf8Encode(header + "\r\n\r\n"));
          append(utf8Encode(normalize(value, false, false)));
        } else {
          const file = WeakMapGet(files, value);
          const blob = WeakMapGet(blobs, value);
          header += "; filename=\"" + normalize(file.name, true, true) +
            "\"\r\nContent-Type: " +
            (blob.type === "" ? "application/octet-stream" : blob.type) +
            "\r\n\r\n";
          append(utf8Encode(header));
          append(blob.bytes);
        }
        append(utf8Encode("\r\n"));
      }
      append(utf8Encode("--" + boundary + "--\r\n"));

      let index = 0;
      let offset = 0;
      const stream = new ReadableStream({
        __proto__: null,
        type: "bytes",
        pull(controller) {
          if (index === parts.length) {
            closeByteStream(controller);
            return;
          }

          const bytes = parts[index];
          const length = typedLength(bytes);
          const size = MathMin(65536, length - offset);
          const view = new Uint8ArrayCtor(
            typedArrayBuffer(bytes), typedOffset(bytes) + offset, size
          );
          const chunk = new Uint8ArrayCtor(copyBufferSource(view));

          offset += size;
          if (offset === length) {
            parts[index] = undefined;
            ++index;
            offset = 0;
          }

          enqueueByteChunk(controller, chunk);
          if (index === parts.length) {
            closeByteStream(controller);
          }
        },
        cancel() {
          while (index < parts.length) {
            parts[index++] = undefined;
          }
          offset = 0;
        }
      });

      return {
        __proto__: null,
        stream,
        type: "multipart/form-data; boundary=" + boundary
      };
    }

    function extractBody(body) {
      const result = { __proto__: null, stream: null, type: null };
      if (body === null || body === undefined) return result;

      if (WeakMapGet(readableStates, body) !== undefined) {
        if (bodyUnusable(body)) throw typeError("Body stream is locked or disturbed");
        result.stream = body;
        return result;
      }

      let bytes;
      if (isBufferSource(body)) {
        bytes = new Uint8ArrayCtor(copyBufferSource(body));
      } else if (WeakMapGet(blobs, body) !== undefined) {
        result.type = WeakMapGet(blobs, body).type || null;
        result.stream = bodyBlobStream(body);
        return result;
      } else if (WeakMapGet(formDataRecords, body) !== undefined) {
        return encodeMultipart(WeakMapGet(formDataRecords, body));
      } else {
        let string;
        if (WeakMapGet(searchParamsRecords, body) !== undefined) {
          string = bodyParamsString(body);
          result.type = "application/x-www-form-urlencoded;charset=UTF-8";
        } else {
          string = toUSVString(body);
          result.type = "text/plain;charset=UTF-8";
        }
        bytes = utf8Encode(string);
      }

      result.stream = new ReadableStream({
        __proto__: null, type: "bytes",
        start(controller) {
          if (typedLength(bytes) !== 0) enqueueByteChunk(controller, bytes);
          closeByteStream(controller);
        }
      });
      return result;
    }

    function bodyUsed(state) {
      return state.stream !== null && WeakMapGet(readableStates, state.stream).disturbed;
    }

    async function bodyReadBytes(stream) {
      if (stream === null) return new Uint8ArrayCtor(0);
      if (bodyUnusable(stream)) throw typeError("Body stream is locked or disturbed");

      const reader = new ReadableStreamDefaultReader(stream);
      const chunks = newList();
      let total = 0;
      // Fetch retains the reader lock after successful or failed consumption.
      for (;;) {
        const { done, value } = await bodyRead(reader);
        if (done) break;
        if (typedKind(value) !== "Uint8Array")
          throw typeError("Body stream chunk must be a Uint8Array");
        const chunk = new Uint8ArrayCtor(copyBufferSource(value));
        total += typedLength(chunk);
        if (total > 9007199254740991) throw typeError("Body is too large");
        listAppend(chunks, chunk);
      }

      if (chunks.length === 1) return chunks[0];
      const bytes = new Uint8ArrayCtor(total);
      let offset = 0;
      for (let i = 0; i < chunks.length; ++i) {
        bodySet(bytes, chunks[i], offset);
        offset += typedLength(chunks[i]);
      }
      return bytes;
    }

    function bodyHTTPWhitespace(code) {
      return code === 9 || code === 10 || code === 13 || code === 32;
    }

    function bodyMimeEssence(type) {
      let start = 0;
      let end = bodyIndexOf(type, ";");
      if (end < 0) end = type.length;
      while (start < end && bodyHTTPWhitespace(StringCharCodeAt(type, start))) ++start;
      while (end > start && bodyHTTPWhitespace(StringCharCodeAt(type, end - 1))) --end;
      return StringPrototypeToLowerCase(StringPrototypeSlice(type, start, end));
    }

    function decodeMultipart(bytes, contentType) {
      const length = typedLength(bytes);
      const offset = typedOffset(bytes);
      const buffer = typedArrayBuffer(bytes);
      const form = new BodyFormData();

      function invalid() {
        throw typeError("Invalid multipart/form-data");
      }

      function view(start, end) {
        return new Uint8ArrayCtor(buffer, offset + start, end - start);
      }

      function decode(start, end) {
        return decodeStreamChunk(
          new TextDecoder("utf-8", { __proto__: null, ignoreBOM: true }),
          view(start, end)
        );
      }

      function whitespace(c) {
        return c === 32 || c === 9;
      }

      function unescapeName(text) {
        let result = "";
        let start = 0;
        for (let i = 0; i + 2 < text.length; ++i) {
          if (StringCharCodeAt(text, i) !== 37) continue;
          const code = StringPrototypeToLowerCase(StringPrototypeSlice(text, i + 1, i + 3));
          if (code !== "0d" && code !== "0a" && code !== "22") continue;
          result += StringPrototypeSlice(text, start, i);
          result += code === "0d" ? "\r" : code === "0a" ? "\n" : '"';
          i += 2;
          start = i + 1;
        }
        return result + StringPrototypeSlice(text, start);
      }

      function parameters(text, expected) {
        const result = { __proto__: null };
        const size = text.length;
        let i = 0;
        function skip() {
          while (i < size && whitespace(StringCharCodeAt(text, i))) ++i;
        }
        skip();
        const first = i;
        while (i < size && StringCharCodeAt(text, i) !== 59 &&
           !whitespace(StringCharCodeAt(text, i))) ++i;
        if (StringPrototypeToLowerCase(StringPrototypeSlice(text, first, i)) !== expected)
          invalid();
        skip();
        while (i < size) {
          if (StringCharCodeAt(text, i++) !== 59) invalid();
          skip();
          if (i === size) break;
          const keyStart = i;
          while (i < size && tokenCharacter(StringCharCodeAt(text, i))) ++i;
          if (i === keyStart) invalid();
          const key = StringPrototypeToLowerCase(StringPrototypeSlice(text, keyStart, i));
          skip();
          if (i === size || StringCharCodeAt(text, i++) !== 61) invalid();
          skip();
          let value = "";
          if (i < size && StringCharCodeAt(text, i) === 34) {
            let start = ++i;
            for (;;) {
              if (i === size) invalid();
              const c = StringCharCodeAt(text, i++);
              if (c === 34) {
                value += StringPrototypeSlice(text, start, i - 1);
                break;
              }
              if (c === 92) {
                if (i === size) invalid();
                value += StringPrototypeSlice(text, start, i - 1);
                const escaped = StringCharCodeAt(text, i);
                if ((escaped < 32 && escaped !== 9) || escaped === 127) invalid();
                value += StringPrototypeSlice(text, i, i + 1);
                start = ++i;
              } else if ((c < 32 && c !== 9) || c === 127) {
                invalid();
              }
            }
          } else {
            const start = i;
            while (i < size && tokenCharacter(StringCharCodeAt(text, i))) ++i;
            if (i === start) invalid();
            value = StringPrototypeSlice(text, start, i);
          }
          if (result[key] !== undefined) invalid();
          result[key] = value;
          skip();
        }
        return result;
      }

      const boundary = parameters(contentType, "multipart/form-data").boundary;
      if (boundary === undefined || boundary.length === 0 || boundary.length > 70 ||
        StringCharCodeAt(boundary, boundary.length - 1) === 32) invalid();
      const marker = newList();
      listAppend(marker, 45);
      listAppend(marker, 45);
      for (let i = 0; i < boundary.length; ++i) {
        const c = StringCharCodeAt(boundary, i);
        if (!(c >= 48 && c <= 57) && !(c >= 65 && c <= 90) &&
          !(c >= 97 && c <= 122) &&
          bodyIndexOf("'()+_,-./:=? ", StringPrototypeSlice(boundary, i, i + 1), 0) < 0)
          invalid();
        listAppend(marker, c);
      }

      // Accept only complete delimiter lines. A matching prefix inside
      // a file is data. Boundary comparisons are bounded by 70 characters.
      function delimiter(start, initial) {
        const limit = length - marker.length;
        for (let i = start; i <= limit; ++i) {
          if (bytes[i] !== 45 || bytes[i + 1] !== 45) continue;
          if (!(initial && i === 0) &&
            (i < start + 2 || bytes[i - 2] !== 13 || bytes[i - 1] !== 10)) continue;
          let j = 2;
          while (j < marker.length && bytes[i + j] === marker[j]) ++j;
          if (j !== marker.length) continue;
          let next = i + j;
          const closing = next + 1 < length && bytes[next] === 45 && bytes[next + 1] === 45;
          if (closing) next += 2;
          while (next < length && whitespace(bytes[next])) ++next;
          if (next + 1 < length && bytes[next] === 13 && bytes[next + 1] === 10)
            next += 2;
          else if (!closing || next !== length)
            continue;
          return { __proto__: null, end: i === 0 ? 0 : i - 2, next, closing };
        }
        invalid();
      }

      let part = delimiter(0, true);
      while (!part.closing) {
        let pos = part.next;
        let disposition;
        let mime;
        for (;;) {
          if (pos + 1 >= length) invalid();
          if (bytes[pos] === 13 && bytes[pos + 1] === 10) {
            pos += 2;
            break;
          }
          const start = pos;
          while (pos < length && tokenCharacter(bytes[pos])) ++pos;
          if (pos === start || pos === length || bytes[pos] !== 58) invalid();
          const key = StringPrototypeToLowerCase(decode(start, pos));
          ++pos;
          while (pos < length && whitespace(bytes[pos])) ++pos;
          const valueStart = pos;
          while (pos < length && bytes[pos] !== 13) {
            const c = bytes[pos++];
            if ((c < 32 && c !== 9) || c === 127) invalid();
          }
          if (pos + 1 >= length || bytes[pos + 1] !== 10) invalid();
          let end = pos;
          while (end > valueStart && whitespace(bytes[end - 1])) --end;
          if (key === "content-disposition") {
            if (disposition !== undefined) invalid();
            disposition = parameters(decode(valueStart, end), "form-data");
          } else if (key === "content-type") {
            if (mime !== undefined || end === valueStart) invalid();
            mime = decode(valueStart, end);
          }
          pos += 2;
        }
        if (disposition === undefined || disposition.name === undefined) invalid();
        const name = unescapeName(disposition.name);
        part = delimiter(pos, false);
        if (disposition.filename !== undefined) {
          const filename = unescapeName(disposition.filename);
          const file = bodyBlobFromBytes(view(pos, part.end),
            mime === undefined ? "application/octet-stream" : mime, filename);
          bodyFormAppend(form, name, file);
        } else {
          bodyFormAppend(form, name, decode(pos, part.end));
        }
      }
      return form;
    }

    async function consumeBody(state, kind) {
      const bytes = await bodyReadBytes(state.stream);
      if (kind === "arrayBuffer") return typedArrayBuffer(bytes);
      if (kind === "bytes") return bytes;

      if (kind === "blob" || kind === "formData") {
        const type = bodyHeaderGet(state.headers, "content-type") || "";
        if (kind === "blob") return bodyBlobFromBytes(bytes, type);
        const essence = bodyMimeEssence(type);
        if (essence === "multipart/form-data") return decodeMultipart(bytes, type);
        if (essence !== "application/x-www-form-urlencoded") {
          throw typeError("Unsupported form data content type.");
        }

        // Preserve the BOM and prevent URLSearchParams stripping a leading '?'.
        const decoder = new TextDecoder("utf-8", { __proto__: null, ignoreBOM: true });
        const params = new URLSearchParams("&" + decodeStreamChunk(decoder, bytes));
        const form = new BodyFormData();
        bodyParamsEach(params, (value, name) => bodyFormAppend(form, name, value));
        return form;
      }

      // Default UTF-8 decoding strips exactly one leading BOM.
      const text = decodeStreamChunk(new TextDecoder("utf-8"), bytes);
      if (kind === "text") return text;
      if (kind === "json") return JSONParse(text);
      throw typeError("Unknown body consumption kind");
    }

    function cloneBody(state) {
      const stream = state.stream;
      if (stream === null) return null;
      if (bodyUnusable(stream)) throw typeError("Body stream is locked or disturbed");
      const branches = bodyTee(stream);
      state.stream = branches[0];
      return branches[1];
    }

    const responses = new WeakMapCtor();

    function copyHeaders(headers) {
      const copy = new Headers();
      const source = WeakMapGet(headersSlots, headers);
      const target = WeakMapGet(headersSlots, copy);
      const rows = sortedHeaders(source);
      for (let i = 0; i < rows.length; i++) {
        storeHeader(target, rows[i][0], rows[i][1], false);
      }
      target.immutable = source.immutable;
      return copy;
    }

    function responseInit(init) {
      const options = toDictionary(init, 'Response');
      const headers = new Headers(options?.headers);
      const code = options?.status;
      const status = code === undefined ? 200 : toUnsignedLong(code) & 65535;
      const text = options?.statusText;
      const statusText = text === undefined ? '' : byteString(text);
      if (status < 200 || status > 599) {
        throw rangeError('Response status must be between 200 and 599.');
      }
      for (let i = 0; i < statusText.length; i++) {
        const c = StringCharCodeAt(statusText, i);
        if ((c < 32 && c !== 9) || c === 127) throw typeError('Invalid status text.');
      }
      return { __proto__: null, headers, status, statusText, type: 'default', stream: null };
    }

    function initializeResponse(target, body, init, json) {
      const state = responseInit(init);
      if (body !== null && body !== undefined) {
        if (state.status === 204 || state.status === 205 || state.status === 304) {
          throw typeError('This status forbids a response body.');
        }
        const extracted = extractBody(body);
        state.stream = extracted.stream;
        const type = json ? 'application/json' : extracted.type;
        const headers = WeakMapGet(headersSlots, state.headers);
        if (type && !MapHas(headers.map, 'content-type')) {
          storeHeader(headers, 'content-type', type, false);
        }
      }
      const self = platformObject(target, Response.prototype);
      WeakMapSet(responses, self, state);
      return self;
    }

    function fixedResponse(status, location) {
      const headers = new Headers();
      const record = WeakMapGet(headersSlots, headers);
      if (location !== undefined) storeHeader(record, 'location', location, false);
      record.immutable = true;
      const self = platformObject(undefined, Response.prototype);
      WeakMapSet(responses, self, {
        __proto__: null, headers, status, statusText: '', type: status ? 'default' : 'error', stream: null,
      });
      return self;
    }

    class Response {
      constructor(body = null, init = undefined) {
        return initializeResponse(new.target, body, init, false);
      }

      static error() {
        return fixedResponse(0);
      }

      static redirect(url, status = 302) {
        requireArguments(arguments.length, 1, 'Response.redirect');
        const input = toUSVString(url);
        const code = toUnsignedLong(status) & 65535;
        const parts = urlParse(input, undefined);
        if (parts === null) throw typeError('Invalid redirect URL.');
        if (code !== 301 && code !== 302 && code !== 303 && code !== 307 && code !== 308) {
          throw rangeError('Invalid redirect status.');
        }
        return fixedResponse(code, parts[kHref]);
      }

      static json(data, init = undefined) {
        requireArguments(arguments.length, 1, 'Response.json');
        const json = JSONStringify(data);
        if (json === undefined) throw typeError('Expected JSON-serializable data.');
        return initializeResponse(undefined, json, init, true);
      }

      clone() {
        const state = WeakMapGet(responses, this);
        if (state === undefined) return notBranded('Response', 'clone', this, arguments);
        const self = platformObject(undefined, Response.prototype);
        const headers = copyHeaders(state.headers);
        const stream = cloneBody(state);
        WeakMapSet(responses, self, { __proto__: null, ...state, headers, stream });
        return self;
      }

      get type() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'type', this, arguments) : state.type;
      }

      get url() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'url', this, arguments) : '';
      }

      get redirected() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'redirected', this, arguments) : false;
      }

      get status() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'status', this, arguments) : state.status;
      }

      get ok() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'ok', this, arguments) : state.status >= 200 && state.status <= 299;
      }

      get statusText() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'statusText', this, arguments) : state.statusText;
      }

      get headers() {
        const state = WeakMapGet(responses, this);
        return state === undefined ? notBranded('Response', 'headers', this, arguments) : state.headers;
      }

    }

    // Fetch Body mixin. Separate named methods keep brand checks specific
    // to each interface while sharing the stream algorithms.
    function installBody(proto, slots, iface) {
      for (const member of ['body', 'bodyUsed']) {
        const getter = {
          get [member]() {
            const state = WeakMapGet(slots, this);
            if (state === undefined) return notBranded(iface, member, this, arguments);
            return member === 'body' ? state.stream : bodyUsed(state);
          },
        };
        ObjectDefineProperty(proto, member, ObjectGetOwnPropertyDescriptor(getter, member));
      }
      for (const member of ['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text']) {
        const method = {
          async [member]() {
            const state = WeakMapGet(slots, this);
            if (state === undefined) return notBranded(iface, member, this, arguments);
            return consumeBody(state, member);
          },
        };
        ObjectDefineProperty(proto, member, ObjectGetOwnPropertyDescriptor(method, member));
      }
    }

    installBody(Response.prototype, responses, 'Response');
    defineInterface(Response, 'Response', undefined);

    const requestSlots = new WeakMapCtor();

    function parseRequestUrl(input) {
      const parts = urlParse(input, undefined);
      if (parts === null || parts[kUsername] || parts[kPassword]) {
        throw typeError('Expected an absolute URL without credentials.');
      }
      return parts[kHref];
    }

    function followSignal(signal) {
      if (signal === null || signal === undefined) return createSignal();
      if (signalStatus(signal) === kNotASignal) throw typeError('Expected an AbortSignal.');
      const inputs = newList();
      listAppend(inputs, signal);
      return dependentSignal(inputs);
    }

    function proxyBody(stream) {
      const transform = new TransformStream();
      const { readable, writable } = WeakMapGet(transformStates, transform);
      observeRejection(beginPipe(stream, writable, undefined));
      return readable;
    }

    function requestEnum(value, allowed, member) {
      const text = `${value}`;
      for (let i = 0; i < allowed.length; ++i) {
        if (text === allowed[i])
          return text;
      }
      throw typeError(`Invalid Request ${member}`);
    }

    function requestMethod(value) {
      const method = byteString(value);
      if (method.length === 0)
        throw typeError('Invalid Request method');
      for (let i = 0; i < method.length; ++i) {
        if (!tokenCharacter(StringCharCodeAt(method, i)))
          throw typeError('Invalid Request method');
      }

      switch (StringPrototypeToLowerCase(method)) {
        case 'connect':
        case 'trace':
        case 'track':
          throw typeError('Forbidden Request method');
        case 'delete': return 'DELETE';
        case 'get': return 'GET';
        case 'head': return 'HEAD';
        case 'options': return 'OPTIONS';
        case 'post': return 'POST';
        case 'put': return 'PUT';
        default: return method;
      }
    }

    function requestReferrer(value) {
      const text = toUSVString(value);
      if (text === '' || text === 'about:client')
        return text;
      return parseRequestUrl(text);
    }

    const requestHeadersHas = uncurryThis(Headers.prototype.has);

    class Request {
      constructor(input, init = undefined) {
        requireArguments(arguments.length, 1, 'Request');

        const source = WeakMapGet(requestSlots, input);
        const url = source === undefined
          ? parseRequestUrl(toUSVString(input))
          : source.url;
        const options = toDictionary(init, 'Request') ?? ObjectCreate(null);

        const body = options.body;
        const cache = options.cache;
        const credentials = options.credentials;
        const duplex = options.duplex;
        const headers = options.headers;
        const integrity = options.integrity;
        const keepalive = options.keepalive;
        const method = options.method;
        const mode = options.mode;
        const redirect = options.redirect;
        const referrer = options.referrer;
        const referrerPolicy = options.referrerPolicy;
        const signal = options.signal;

        const hasInit = body !== undefined || cache !== undefined ||
          credentials !== undefined || duplex !== undefined ||
          headers !== undefined || integrity !== undefined ||
          keepalive !== undefined || method !== undefined ||
          mode !== undefined || redirect !== undefined ||
          referrer !== undefined || referrerPolicy !== undefined ||
          signal !== undefined;

        const state = {
          __proto__: null, url,
          method: source === undefined ? 'GET' : source.method,
          headers: undefined,
          stream: null,
          mode: source === undefined ? 'cors' : source.mode,
          credentials: source === undefined ? 'same-origin' : source.credentials,
          cache: source === undefined ? 'default' : source.cache,
          redirect: source === undefined ? 'follow' : source.redirect,
          referrer: source === undefined || hasInit ? 'about:client' : source.referrer,
          referrerPolicy: source === undefined || hasInit ? '' : source.referrerPolicy,
          integrity: source === undefined ? '' : source.integrity,
          keepalive: source === undefined ? false : source.keepalive,
          signal: undefined,
          streaming: false
        };

        if (cache !== undefined)
          state.cache = requestEnum(cache, [
            'default', 'no-store', 'reload', 'no-cache',
            'force-cache', 'only-if-cached'
          ], 'cache');

        if (credentials !== undefined)
          state.credentials = requestEnum(credentials, [
            'omit', 'same-origin', 'include'
          ], 'credentials');

        if (duplex !== undefined)
          requestEnum(duplex, ['half'], 'duplex');

        if (integrity !== undefined)
          state.integrity = `${integrity}`;
        if (keepalive !== undefined)
          state.keepalive = !!keepalive;
        if (method !== undefined)
          state.method = requestMethod(method);

        if (mode !== undefined)
          state.mode = requestEnum(mode, [
            'same-origin', 'no-cors', 'cors'
          ], 'mode');

        if (redirect !== undefined)
          state.redirect = requestEnum(redirect, [
            'follow', 'error', 'manual'
          ], 'redirect');

        if (referrer !== undefined)
          state.referrer = requestReferrer(referrer);

        if (referrerPolicy !== undefined)
          state.referrerPolicy = requestEnum(referrerPolicy, [
            '', 'no-referrer', 'no-referrer-when-downgrade',
            'same-origin', 'origin', 'strict-origin',
            'origin-when-cross-origin', 'strict-origin-when-cross-origin',
            'unsafe-url'
          ], 'referrerPolicy');

        if (state.cache === 'only-if-cached' && state.mode !== 'same-origin')
          throw typeError('only-if-cached requires same-origin mode');

        if (state.mode === 'no-cors' && state.method !== 'GET' &&
          state.method !== 'HEAD' && state.method !== 'POST')
          throw typeError('Invalid method for no-cors mode');

        state.signal = followSignal(signal !== undefined
          ? signal
          : source === undefined ? null : source.signal);

        state.headers = headers !== undefined
          ? new Headers(headers)
          : source === undefined ? new Headers() : copyHeaders(source.headers);

        const hasBody = body !== undefined && body !== null;
        const inheritBody = !hasBody && source !== undefined && source.stream !== null;

        if ((hasBody || inheritBody) &&
          (state.method === 'GET' || state.method === 'HEAD'))
          throw typeError('GET and HEAD requests cannot have a body');

        if (hasBody) {
          state.streaming = WeakMapGet(readableStates, body) !== undefined;
          if (state.streaming && duplex === undefined)
            throw typeError('A streaming request body requires duplex half');
        } else if (inheritBody) {
          state.streaming = source.streaming;
        }

        if (state.streaming) {
          if (state.keepalive)
            throw typeError('Streaming request bodies cannot use keepalive');
          if (state.mode !== 'same-origin' && state.mode !== 'cors')
            throw typeError('Invalid mode for a streaming request body');
        }

        const request = platformObject(new.target, Request.prototype);

        if (hasBody) {
          const extracted = extractBody(body);
          state.stream = extracted.stream;
          if (extracted.type != null && !requestHeadersHas(state.headers, 'content-type'))
            storeHeader(WeakMapGet(headersSlots, state.headers),
              'content-type', extracted.type, false);
        } else if (inheritBody) {
          if (bodyUnusable(source.stream))
            throw typeError('Request body is unusable');
          state.stream = proxyBody(source.stream);
        }

        WeakMapSet(requestSlots, request, state);
        return request;
      }

      clone() {
        const state = WeakMapGet(requestSlots, this);
        if (state === undefined) return notBranded('Request', 'clone', this, arguments);
        if (state.stream !== null && bodyUnusable(state.stream))
          throw typeError('Request body is unusable');
        const request = platformObject(undefined, Request.prototype);
        const copy = { __proto__: null, ...state, headers: copyHeaders(state.headers),
          signal: followSignal(state.signal) };
        if (state.stream !== null)
          copy.stream = cloneBody(state);
        WeakMapSet(requestSlots, request, copy);
        return request;
      }
    }

    for (const member of ['method', 'url', 'headers', 'destination', 'referrer', 'referrerPolicy',
               'mode', 'credentials', 'cache', 'redirect', 'integrity', 'keepalive', 'signal', 'duplex']) {
      const getter = {
        get [member]() {
          const state = WeakMapGet(requestSlots, this);
          if (state === undefined) return notBranded('Request', member, this, arguments);
          if (member === 'destination') return '';
          if (member === 'duplex') return 'half';
          return state[member];
        },
      };
      ObjectDefineProperty(Request.prototype, member, ObjectGetOwnPropertyDescriptor(getter, member));
    }
    installBody(Request.prototype, requestSlots, 'Request');
    defineInterface(Request, 'Request', undefined);
  }

  // ------------------------------------------------------------------
  // atob and btoa (HTML Standard)
  // ------------------------------------------------------------------

  // Methods, so they are not constructors and have no prototype property.
  const operations = {
    atob(data) {
      requireArguments(arguments.length, 1, 'atob');
      const result = nativeAtob(`${data}`);

      if (result === null) {
        throw new DOMException('atob: the string is not correctly encoded base64.',
                               'InvalidCharacterError');
      }

      return result;
    },

    btoa(data) {
      requireArguments(arguments.length, 1, 'btoa');
      const result = nativeBtoa(`${data}`);

      if (result === null) {
        throw new DOMException('btoa: the string contains a character outside of Latin-1.',
                               'InvalidCharacterError');
      }

      return result;
    },
  };

  ObjectDefineProperty(global, 'atob', {
    value: operations.atob, writable: true, enumerable: true, configurable: true,
  });
  ObjectDefineProperty(global, 'btoa', {
    value: operations.btoa, writable: true, enumerable: true, configurable: true,
  });

  // ------------------------------------------------------------------
  // Events (DOM Standard), Phase 10.2
  // ------------------------------------------------------------------

  const kNone = 0;
  const kAtTarget = 2;
  const eventPhases = ['NONE', 'CAPTURING_PHASE', 'AT_TARGET', 'BUBBLING_PHASE'];

  // An event's internal record (never exposed), or undefined if `value` is
  // not an Event. Set by Event's static block.
  let eventStateOf;
  // An ErrorEvent's [message, filename, lineno, colno, error], or
  // undefined. Set by ErrorEvent's static block.
  let errorEventFields;
  // An AbortSignal's internal record, or undefined if `value` is not an
  // AbortSignal of this realm. Set by AbortSignal's static block (10.3).
  let signalStateOf;

  function setCanceled(state) {
    if (state.cancelable && !state.inPassiveListener) {
      state.canceled = true;
    }
  }

  // [LegacyUnforgeable] isTrusted: an own accessor on every event, with one
  // getter shared by all of them.
  const isTrustedGetter = ObjectGetOwnPropertyDescriptor({
    get isTrusted() {
      const state = eventStateOf(this);
      return state !== undefined ? state.isTrusted
                                 : notBranded('Event', 'isTrusted', this, arguments);
    },
  }, 'isTrusted').get;
  members['Event.isTrusted'] = isTrustedGetter;

  // Event -> its internal record.
  const eventStates = new WeakMapCtor();
  eventStateOf = (value) => WeakMapGet(eventStates, value);

  class Event {
    constructor(type, eventInitDict = undefined) {
      requireArguments(arguments.length, 1, 'Event constructor');
      type = `${type}`;
      const init = toDictionary(eventInitDict, 'Event constructor');
      const bubbles = init === undefined ? false : !!init.bubbles;
      const cancelable = init === undefined ? false : !!init.cancelable;
      const composed = init === undefined ? false : !!init.composed;
      const self = platformObject(new.target, Event.prototype);
      WeakMapSet(eventStates, self, {
        __proto__: null,
        type,
        bubbles,
        cancelable,
        composed,
        target: null,
        currentTarget: null,
        eventPhase: kNone,
        stopPropagation: false,
        stopImmediatePropagation: false,
        canceled: false,
        inPassiveListener: false,
        dispatching: false,
        isTrusted: false,
        timeStamp: now(),
      });
      ObjectDefineProperty(self, 'isTrusted', {
        get: isTrustedGetter, set: undefined, enumerable: true, configurable: false,
      });
      return self;
    }

    get type() {
      const state = eventStateOf(this);
      return state !== undefined ? state.type : notBranded('Event', 'type', this, arguments);
    }

    get target() {
      const state = eventStateOf(this);
      return state !== undefined ? state.target : notBranded('Event', 'target', this, arguments);
    }

    get srcElement() {
      const state = eventStateOf(this);
      return state !== undefined ? state.target : notBranded('Event', 'srcElement', this, arguments);
    }

    get currentTarget() {
      const state = eventStateOf(this);
      return state !== undefined ? state.currentTarget
                                 : notBranded('Event', 'currentTarget', this, arguments);
    }

    composedPath() {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'composedPath', this, arguments);
      }

      // An EventTarget that is not a node: the path is the target alone.
      return state.dispatching ? [state.target] : [];
    }

    get eventPhase() {
      const state = eventStateOf(this);
      return state !== undefined ? state.eventPhase : notBranded('Event', 'eventPhase', this, arguments);
    }

    stopPropagation() {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'stopPropagation', this, arguments);
      }

      state.stopPropagation = true;
    }

    get cancelBubble() {
      const state = eventStateOf(this);
      return state !== undefined ? state.stopPropagation
                                 : notBranded('Event', 'cancelBubble', this, arguments);
    }

    set cancelBubble(value) {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'cancelBubble=', this, arguments);
      }

      if (value) {
        state.stopPropagation = true;
      }
    }

    stopImmediatePropagation() {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'stopImmediatePropagation', this, arguments);
      }

      state.stopPropagation = true;
      state.stopImmediatePropagation = true;
    }

    get bubbles() {
      const state = eventStateOf(this);
      return state !== undefined ? state.bubbles : notBranded('Event', 'bubbles', this, arguments);
    }

    get cancelable() {
      const state = eventStateOf(this);
      return state !== undefined ? state.cancelable : notBranded('Event', 'cancelable', this, arguments);
    }

    get returnValue() {
      const state = eventStateOf(this);
      return state !== undefined ? !state.canceled : notBranded('Event', 'returnValue', this, arguments);
    }

    set returnValue(value) {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'returnValue=', this, arguments);
      }

      if (!value) {
        setCanceled(state);
      }
    }

    preventDefault() {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'preventDefault', this, arguments);
      }

      setCanceled(state);
    }

    get defaultPrevented() {
      const state = eventStateOf(this);
      return state !== undefined ? state.canceled
                                 : notBranded('Event', 'defaultPrevented', this, arguments);
    }

    get composed() {
      const state = eventStateOf(this);
      return state !== undefined ? state.composed : notBranded('Event', 'composed', this, arguments);
    }

    get timeStamp() {
      const state = eventStateOf(this);
      return state !== undefined ? state.timeStamp : notBranded('Event', 'timeStamp', this, arguments);
    }

    initEvent(type, bubbles = false, cancelable = false) {
      const state = eventStateOf(this);

      if (state === undefined) {
        return notBranded('Event', 'initEvent', this, arguments);
      }

      requireArguments(arguments.length, 1, 'Event.initEvent');
      type = `${type}`;
      bubbles = !!bubbles;
      cancelable = !!cancelable;

      if (!state.dispatching) {
        initializeEvent(state, type, bubbles, cancelable);
      }
    }
  }

  // The DOM "initialize" steps (initEvent, initCustomEvent).
  function initializeEvent(state, type, bubbles, cancelable) {
    state.stopPropagation = false;
    state.stopImmediatePropagation = false;
    state.canceled = false;
    state.isTrusted = false;
    state.target = null;
    state.type = type;
    state.bubbles = bubbles;
    state.cancelable = cancelable;
  }

  defineInterface(Event, 'Event', undefined);

  for (let i = 0; i < eventPhases.length; i++) {
    const constant = { value: i, writable: false, enumerable: true, configurable: false };
    ObjectDefineProperty(Event, eventPhases[i], constant);
    ObjectDefineProperty(Event.prototype, eventPhases[i], constant);
  }

  class CustomEvent extends Event {
    #detail;

    static #is(value) {
      return isObject(value) && #detail in value;
    }

    constructor(type, eventInitDict = undefined) {
      requireArguments(arguments.length, 1, 'CustomEvent constructor');
      super(type, eventInitDict);
      const init = toDictionary(eventInitDict, 'CustomEvent constructor');
      const detail = init === undefined ? undefined : init.detail;
      this.#detail = detail === undefined ? null : detail;
    }

    get detail() {
      return CustomEvent.#is(this) ? this.#detail : notBranded('CustomEvent', 'detail', this, arguments);
    }

    initCustomEvent(type, bubbles = false, cancelable = false, detail = null) {
      if (!CustomEvent.#is(this)) {
        return notBranded('CustomEvent', 'initCustomEvent', this, arguments);
      }

      requireArguments(arguments.length, 1, 'CustomEvent.initCustomEvent');
      type = `${type}`;
      bubbles = !!bubbles;
      cancelable = !!cancelable;
      const state = eventStateOf(this);

      if (!state.dispatching) {
        initializeEvent(state, type, bubbles, cancelable);
        this.#detail = detail;
      }
    }
  }

  defineInterface(CustomEvent, 'CustomEvent', undefined);

  class ErrorEvent extends Event {
    #message;
    #filename;
    #lineno;
    #colno;
    #error;

    static #is(value) {
      return isObject(value) && #message in value;
    }

    constructor(type, eventInitDict = undefined) {
      requireArguments(arguments.length, 1, 'ErrorEvent constructor');
      super(type, eventInitDict);
      const init = toDictionary(eventInitDict, 'ErrorEvent constructor');
      let colno = 0;
      let error;
      let filename = '';
      let lineno = 0;
      let message = '';

      // ErrorEventInit's own members, in lexicographic order.
      if (init !== undefined) {
        const colnoValue = init.colno;
        colno = colnoValue === undefined ? 0 : toUnsignedLong(colnoValue);
        error = init.error;
        const filenameValue = init.filename;
        filename = filenameValue === undefined ? '' : toUSVString(filenameValue);
        const linenoValue = init.lineno;
        lineno = linenoValue === undefined ? 0 : toUnsignedLong(linenoValue);
        const messageValue = init.message;
        message = messageValue === undefined ? '' : `${messageValue}`;
      }

      this.#message = message;
      this.#filename = filename;
      this.#lineno = lineno;
      this.#colno = colno;
      this.#error = error;
    }

    get message() {
      return ErrorEvent.#is(this) ? this.#message : notBranded('ErrorEvent', 'message', this, arguments);
    }

    get filename() {
      return ErrorEvent.#is(this) ? this.#filename : notBranded('ErrorEvent', 'filename', this, arguments);
    }

    get lineno() {
      return ErrorEvent.#is(this) ? this.#lineno : notBranded('ErrorEvent', 'lineno', this, arguments);
    }

    get colno() {
      return ErrorEvent.#is(this) ? this.#colno : notBranded('ErrorEvent', 'colno', this, arguments);
    }

    get error() {
      return ErrorEvent.#is(this) ? this.#error : notBranded('ErrorEvent', 'error', this, arguments);
    }

    // For the onerror handler's five arguments.
    static {
      errorEventFields = (event) => (ErrorEvent.#is(event)
        ? [event.#message, event.#filename, event.#lineno, event.#colno, event.#error]
        : undefined);
    }
  }

  defineInterface(ErrorEvent, 'ErrorEvent', undefined);

  class PromiseRejectionEvent extends Event {
    #promise;
    #reason;

    static #is(value) {
      return isObject(value) && #promise in value;
    }

    constructor(type, eventInitDict) {
      requireArguments(arguments.length, 2, 'PromiseRejectionEvent constructor');
      super(type, eventInitDict);
      const init = toDictionary(eventInitDict, 'PromiseRejectionEvent constructor');
      const promise = init === undefined ? undefined : init.promise;

      // `required object promise` (the HTML Standard no longer converts it
      // to a Promise).
      if (!isObject(promise)) {
        throw typeError(promise === undefined
          ? "PromiseRejectionEvent constructor: the 'promise' member is required."
          : "PromiseRejectionEvent constructor: the 'promise' member is not an object.");
      }

      this.#promise = promise;
      this.#reason = init.reason;
    }

    get promise() {
      return PromiseRejectionEvent.#is(this) ? this.#promise
                                             : notBranded('PromiseRejectionEvent', 'promise', this, arguments);
    }

    get reason() {
      return PromiseRejectionEvent.#is(this) ? this.#reason
                                             : notBranded('PromiseRejectionEvent', 'reason', this, arguments);
    }
  }

  defineInterface(PromiseRejectionEvent, 'PromiseRejectionEvent', undefined);

  // ------------------------------------------------------------------
  // EventTarget (DOM Standard), Phase 10.2
  // ------------------------------------------------------------------

  // EventTarget -> Map(type -> listener list). A WeakMap rather than a
  // private field, so the global object can be an EventTarget too.
  const eventTargets = new WeakMapCtor();

  // Lists are null-prototype array-likes: appending to one can never reach
  // a setter that user code put on Array.prototype or Object.prototype.
  function newList() {
    return { __proto__: null, length: 0 };
  }

  function listAppend(list, item) {
    list[list.length] = item;
    list.length = list.length + 1;
  }

  function listCopy(list, skip) {
    const copy = newList();

    for (let i = 0; i < list.length; i++) {
      if (list[i] !== skip) {
        listAppend(copy, list[i]);
      }
    }

    return copy;
  }

  // EventListener? callback: null, or any object (a function, or an object
  // whose handleEvent is looked up at each dispatch).
  function toListener(callback, where) {
    if (callback === undefined || callback === null) {
      return null;
    }

    if (!isObject(callback)) {
      throw typeError(`${where}: parameter 2 is not an object.`);
    }

    return callback;
  }

  // The DOM "flatten" and "flatten more" steps. Options are a boolean
  // (capture) or a dictionary, read in WebIDL order: capture, then once,
  // passive and signal.
  function flattenOptions(options, add, where) {
    const flat = { __proto__: null, capture: false, once: false, passive: false, signal: undefined };

    if (options === undefined || options === null) {
      return flat;
    }

    if (!isObject(options)) {
      flat.capture = !!options;
      return flat;
    }

    flat.capture = !!options.capture;

    if (add) {
      flat.once = !!options.once;
      const passive = options.passive;
      flat.passive = passive === undefined ? false : !!passive;

      const signal = options.signal;

      // `AbortSignal signal` is not nullable: null is a TypeError too. A
      // signal of another compartment is accepted (signalStatus).
      if (signal !== undefined) {
        if (signalStatus(signal) === kNotASignal) {
          throw typeError(`${where}: the 'signal' option is not an AbortSignal.`);
        }

        flat.signal = signal;
      }
    }

    return flat;
  }

  // The listener list of `target`, an EventTarget (or the global object),
  // or undefined.
  function targetListeners(target) {
    return WeakMapGet(eventTargets, target);
  }

  // Appends a listener to `target`'s list (`map`) and returns its record,
  // or returns undefined if an equal one is already there.
  function addListener(target, map, type, callback, flat) {
    let list = MapGet(map, type);

    if (list === undefined) {
      list = newList();
      MapSet(map, type, list);
    }

    for (let i = 0; i < list.length; i++) {
      if (list[i].callback === callback && list[i].capture === flat.capture) {
        return undefined;
      }
    }

    const listener = {
      __proto__: null,
      type,
      callback,
      capture: flat.capture,
      once: flat.once,
      passive: flat.passive,
      removed: false,
    };

    listAppend(list, listener);
    listenersChanged(target, type);
    return listener;
  }

  // The DOM "remove an event listener" steps. Removing a listener that is
  // no longer in the list does nothing more.
  function removeListener(target, map, listener) {
    const list = MapGet(map, listener.type);
    listener.removed = true;

    if (list !== undefined) {
      MapSet(map, listener.type, listCopy(list, listener));
      listenersChanged(target, listener.type);
    }
  }

  // Calls one listener. An exception it throws is reported (an "error"
  // event on the program's global object; uncaught if not prevented) and
  // the dispatch goes on.
  function callListener(callback, thisValue, event) {
    try {
      if (typeof callback === 'function') {
        ReflectApply(callback, thisValue, [event]);
      } else {
        const handleEvent = callback.handleEvent;

        if (typeof handleEvent !== 'function') {
          throw typeError("The event listener's handleEvent is not a function.");
        }

        ReflectApply(handleEvent, callback, [event]);
      }
    } catch (error) {
      reportException(error, 0);
    }
  }

  // The DOM "inner invoke" steps, on a copy of the target's list.
  function invokeListeners(target, map, event, state, capturing) {
    if (state.stopPropagation) {
      return;
    }

    state.currentTarget = target;
    const list = MapGet(map, state.type);

    if (list === undefined) {
      return;
    }

    const listeners = listCopy(list, undefined);

    for (let i = 0; i < listeners.length; i++) {
      const listener = listeners[i];

      if (listener.removed || listener.capture !== capturing) {
        continue;
      }

      if (listener.once) {
        removeListener(target, map, listener);
      }

      if (listener.passive) {
        state.inPassiveListener = true;
      }

      callListener(listener.callback, target, event);
      state.inPassiveListener = false;

      if (state.stopImmediatePropagation) {
        break;
      }
    }
  }

  // The DOM "dispatch" steps for a target that is not a node: the path is
  // the target alone, so capturing listeners run first, then the others,
  // all at AT_TARGET.
  function dispatch(target, map, event, state) {
    state.dispatching = true;
    state.target = target;
    state.eventPhase = kAtTarget;
    invokeListeners(target, map, event, state, true);
    invokeListeners(target, map, event, state, false);
    state.eventPhase = kNone;
    state.currentTarget = null;
    state.dispatching = false;
    state.stopPropagation = false;
    state.stopImmediatePropagation = false;
    return !state.canceled;
  }

  class EventTarget {
    constructor() {
      const self = platformObject(new.target, EventTarget.prototype);
      WeakMapSet(eventTargets, self, new MapCtor());
      return self;
    }

    // WebIDL: an operation called with an undefined or null `this` acts on
    // the global object, which is an EventTarget (so a bare
    // addEventListener(...) works).
    addEventListener(type, callback, options = undefined) {
      const self = this === undefined || this === null ? global : this;
      const map = targetListeners(self);

      if (map === undefined) {
        return notBranded('EventTarget', 'addEventListener', this, arguments);
      }

      requireArguments(arguments.length, 2, 'EventTarget.addEventListener');
      type = `${type}`;
      callback = toListener(callback, 'EventTarget.addEventListener');
      const flat = flattenOptions(options, true, 'EventTarget.addEventListener');

      // The DOM "add an event listener" steps: nothing is added with a
      // signal that is already aborted; aborting it later removes the
      // listener.
      if ((flat.signal !== undefined && signalStatus(flat.signal) === kSignalAborted) ||
          callback === null) {
        return;
      }

      const listener = addListener(self, map, type, callback, flat);

      if (listener !== undefined && flat.signal !== undefined) {
        signalFollow(flat.signal, () => removeListener(self, map, listener), listener);
      }
    }

    removeEventListener(type, callback, options = undefined) {
      const self = this === undefined || this === null ? global : this;
      const map = targetListeners(self);

      if (map === undefined) {
        return notBranded('EventTarget', 'removeEventListener', this, arguments);
      }

      requireArguments(arguments.length, 2, 'EventTarget.removeEventListener');
      type = `${type}`;
      callback = toListener(callback, 'EventTarget.removeEventListener');
      const flat = flattenOptions(options, false, 'EventTarget.removeEventListener');
      const list = MapGet(map, type);

      for (let i = 0; list !== undefined && i < list.length; i++) {
        if (list[i].callback === callback && list[i].capture === flat.capture) {
          removeListener(self, map, list[i]);
          return;
        }
      }
    }

    dispatchEvent(event) {
      const self = this === undefined || this === null ? global : this;
      const map = targetListeners(self);

      if (map === undefined) {
        return notBranded('EventTarget', 'dispatchEvent', this, arguments);
      }

      requireArguments(arguments.length, 1, 'EventTarget.dispatchEvent');
      const state = eventStateOf(event);

      if (state === undefined) {
        throw typeError("EventTarget.dispatchEvent: parameter 1 is not of type 'Event'.");
      }

      if (state.dispatching) {
        throw new DOMException('EventTarget.dispatchEvent: the event is already being dispatched.',
                               'InvalidStateError');
      }

      state.isTrusted = false;
      return dispatch(self, map, event, state);
    }
  }

  defineInterface(EventTarget, 'EventTarget', undefined);

  // The global object is an EventTarget, as a worker's global is.
  WeakMapSet(eventTargets, global, new MapCtor());
  ObjectSetPrototypeOf(global, EventTarget.prototype);

  // ------------------------------------------------------------------
  // The global object's attributes (HTML Standard), Phase 10.2
  // ------------------------------------------------------------------

  // Event handler attributes (the HTML "event handler" rules), for any
  // target: the global object's onerror, onunhandledrejection and
  // onrejectionhandled, and AbortSignal's onabort (10.3). Setting one to an
  // object adds a listener the first time; setting it to anything else
  // removes that listener. Setting it again keeps the listener's place.
  //
  // target -> null-prototype { type -> { value, listener } }
  const eventHandlers = new WeakMapCtor();
  const handlerOptions = { __proto__: null, capture: false, once: false, passive: false, signal: undefined };

  function getEventHandler(target, type) {
    const handlers = WeakMapGet(eventHandlers, target);
    const handler = handlers === undefined ? undefined : handlers[type];
    return handler === undefined ? null : handler.value;
  }

  // The HTML "event handler processing algorithm". `special`: the global
  // object's onerror (OnErrorEventHandler), which gets five arguments and
  // cancels the event by returning true.
  function runEventHandler(handler, special, event) {
    const callback = handler.value;

    if (callback === null) {
      return;
    }

    const state = eventStateOf(event);
    const fields = special ? errorEventFields(event) : undefined;

    // A non-callable object makes ReflectApply throw a TypeError, which
    // callListener reports like any listener's exception.
    if (fields !== undefined && state.type === 'error') {
      if (ReflectApply(callback, state.currentTarget, fields) === true) {
        setCanceled(state);
      }
    } else if (ReflectApply(callback, state.currentTarget, [event]) === false) {
      setCanceled(state);
    }
  }

  function setEventHandler(target, type, value) {
    const callback = isObject(value) ? value : null;
    let handlers = WeakMapGet(eventHandlers, target);

    if (handlers === undefined) {
      if (callback === null) {
        return;
      }

      handlers = { __proto__: null };
      WeakMapSet(eventHandlers, target, handlers);
    }

    let handler = handlers[type];

    if (handler === undefined) {
      if (callback === null) {
        return;
      }

      handler = { __proto__: null, value: null, listener: undefined };
      handlers[type] = handler;
    }

    handler.value = callback;
    const map = targetListeners(target);

    if (callback === null) {
      if (handler.listener !== undefined) {
        const listener = handler.listener;
        handler.listener = undefined;
        removeListener(target, map, listener);
      }

      return;
    }

    if (handler.listener === undefined) {
      const special = type === 'error' && target === global;
      handler.listener = addListener(target, map, type,
                                     (event) => runEventHandler(handler, special, event),
                                     handlerOptions);
    }
  }

  function checkGlobal(self) {
    if (self !== undefined && self !== null && self !== global) {
      throw typeError('Illegal invocation: not the global object.');
    }
  }

  class Navigator {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get userAgent() {
      // D13: the name only, no version.
      return this === navigatorObject ? 'Forge' : notBranded('Navigator', 'userAgent', this, arguments);
    }
  }

  defineInterface(Navigator, 'Navigator', undefined, false);
  // One per realm, frozen: in a package compartment it is shared by every
  // package there, so no package may change it.
  const navigatorObject = ObjectFreeze(createPlatformObject(Navigator.prototype, kPlatformObject));

  const globalAttributes = {
    get self() {
      checkGlobal(this);
      return global;
    },
    // [Replaceable]
    set self(value) {
      checkGlobal(this);
      ObjectDefineProperty(global, 'self', {
        value, writable: true, enumerable: true, configurable: true,
      });
    },
    get navigator() {
      checkGlobal(this);
      return navigatorObject;
    },
    get onerror() {
      checkGlobal(this);
      return getEventHandler(global, 'error');
    },
    set onerror(value) {
      checkGlobal(this);
      setEventHandler(global, 'error', value);
    },
    get onunhandledrejection() {
      checkGlobal(this);
      return getEventHandler(global, 'unhandledrejection');
    },
    set onunhandledrejection(value) {
      checkGlobal(this);
      setEventHandler(global, 'unhandledrejection', value);
    },
    get onrejectionhandled() {
      checkGlobal(this);
      return getEventHandler(global, 'rejectionhandled');
    },
    set onrejectionhandled(value) {
      checkGlobal(this);
      setEventHandler(global, 'rejectionhandled', value);
    },
  };

  const globalAttributeNames = ['self', 'navigator', 'onerror', 'onunhandledrejection',
                                'onrejectionhandled'];

  for (let i = 0; i < globalAttributeNames.length; i++) {
    const desc = ObjectGetOwnPropertyDescriptor(globalAttributes, globalAttributeNames[i]);
    ObjectDefineProperty(global, globalAttributeNames[i], {
      get: desc.get, set: desc.set, enumerable: true, configurable: true,
    });
  }

  // reportError (HTML Standard): reports `e` as an uncaught exception would
  // be, without throwing.
  const globalOperations = {
    reportError(e) {
      requireArguments(arguments.length, 1, 'reportError');
      reportException(e, 1);
    },
  };

  ObjectDefineProperty(global, 'reportError', {
    value: globalOperations.reportError, writable: true, enumerable: true, configurable: true,
  });

  // ------------------------------------------------------------------
  // AbortController and AbortSignal (DOM Standard), Phase 10.3
  // ------------------------------------------------------------------

  // signalStatus results.
  const kNotASignal = 0;
  const kSignalNotAborted = 1;
  const kSignalAborted = 2;

  const noArguments = { __proto__: null, length: 0 };

  // Calls a hidden member ("AbortSignal.~status" and so on, below) of the
  // compartment that owns `signal`, a wrapper of an object of another
  // compartment. Undefined if `signal` is not such a wrapper.
  function foreignSignalCall(member, signal, args) {
    const box = { __proto__: null, value: undefined };
    return forward(`AbortSignal.~${member}`, signal, args, box) ? box.value : undefined;
  }

  // kNotASignal, kSignalNotAborted or kSignalAborted. A signal of another
  // compartment is a signal too: its own compartment answers.
  function signalStatus(value) {
    const state = signalStateOf(value);

    if (state !== undefined) {
      return state.aborted ? kSignalAborted : kSignalNotAborted;
    }

    const status = foreignSignalCall('status', value, noArguments);
    return status === kSignalNotAborted || status === kSignalAborted ? status : kNotASignal;
  }

  // The abort reason of a signal of another compartment that is aborted.
  function foreignSignalReason(signal) {
    return foreignSignalCall('reason', signal, noArguments);
  }

  // The DOM "add" abort steps: `algorithm` runs when `signal` (a signal,
  // of this compartment or another, that is not aborted) is aborted.
  // `listener`: the listener record the algorithm removes, if any; an
  // algorithm whose listener is gone already may be dropped.
  function signalFollow(signal, algorithm, listener) {
    const state = signalStateOf(signal);

    if (state !== undefined) {
      addAlgorithm(state, algorithm, listener);
    } else {
      foreignSignalCall('follow', signal, { __proto__: null, length: 1, 0: algorithm });
    }
  }

  function addAlgorithm(state, algorithm, listener) {
    if (state.aborted) {
      return;
    }

    let algorithms = state.algorithms;

    // Listeners removed since (removeEventListener, once) leave dead
    // algorithms behind; drop them now and then, so a long-lived signal
    // used for many short-lived listeners does not grow without bound.
    if (algorithms.length >= state.algorithmsPruneAt) {
      const kept = newList();

      for (let i = 0; i < algorithms.length; i++) {
        if (algorithms[i].listener === undefined || !algorithms[i].listener.removed) {
          listAppend(kept, algorithms[i]);
        }
      }

      algorithms = kept;
      state.algorithms = kept;
      state.algorithmsPruneAt = kept.length * 2 > 32 ? kept.length * 2 : 32;
    }

    listAppend(algorithms, { __proto__: null, run: algorithm, listener });
    updateRetention(state);
  }

  // A dependent signal (AbortSignal.any) is linked to each of its sources
  // by a record that both hold. The source holds the dependent weakly
  // (link.ref), except while the dependent has abort listeners or abort
  // algorithms (link.strong): then it must stay alive as long as a source
  // that can abort it does (the DOM Standard's garbage collection rules).
  // The dependent holds a source of this compartment weakly (link.source)
  // and one of another compartment strongly (link.foreign).
  function linkTarget(link) {
    return link.strong !== undefined ? link.strong : WeakRefDeref(link.ref);
  }

  function updateRetention(state) {
    if (!state.dependent) {
      return;
    }

    const list = MapGet(targetListeners(state.signal), 'abort');
    const retain = !state.aborted &&
                   (state.algorithms.length > 0 || (list !== undefined && list.length > 0));

    if (retain === state.retained) {
      return;
    }

    state.retained = retain;

    for (let i = 0; i < state.links.length; i++) {
      state.links[i].strong = retain ? state : undefined;
    }
  }

  // Called when `target`'s listeners for `type` changed.
  function listenersChanged(target, type) {
    if (type === 'abort') {
      const state = signalStateOf(target);

      if (state !== undefined) {
        updateRetention(state);
      }
    }
  }

  function linkLocal(dependent, source) {
    for (let i = 0; i < dependent.links.length; i++) {
      const link = dependent.links[i];

      if (link.source !== undefined && WeakRefDeref(link.source) === source) {
        return;
      }
    }

    const link = {
      __proto__: null,
      ref: new WeakRefCtor(dependent),
      strong: undefined,
      source: new WeakRefCtor(source),
      foreign: undefined,
    };

    listAppend(dependent.links, link);
    let dependents = source.dependents;

    // Drop links to dependents that are gone or aborted now and then.
    if (dependents.length >= source.dependentsPruneAt) {
      const kept = newList();

      for (let i = 0; i < dependents.length; i++) {
        const target = linkTarget(dependents[i]);

        if (target !== undefined && !target.aborted) {
          listAppend(kept, dependents[i]);
        }
      }

      dependents = kept;
      source.dependents = kept;
      source.dependentsPruneAt = kept.length * 2 > 32 ? kept.length * 2 : 32;
    }

    listAppend(dependents, link);
  }

  // A source of another compartment: its own compartment runs an
  // algorithm of ours when it aborts (before its own abort event).
  function linkForeign(dependent, signal) {
    for (let i = 0; i < dependent.links.length; i++) {
      if (dependent.links[i].foreign === signal) {
        return;
      }
    }

    const link = {
      __proto__: null,
      ref: new WeakRefCtor(dependent),
      strong: undefined,
      source: undefined,
      foreign: signal,
    };

    listAppend(dependent.links, link);
    foreignSignalCall('follow', signal, {
      __proto__: null,
      length: 1,
      0: () => {
        const target = linkTarget(link);

        if (target !== undefined && !target.aborted) {
          signalAbort(target, foreignSignalReason(signal));
        }
      },
    });
  }

  // The DOM "signal abort" steps. Every dependent is marked aborted before
  // any abort event fires.
  function signalAbort(state, reason) {
    if (state.aborted) {
      return;
    }

    state.aborted = true;
    state.reason = reason !== undefined
      ? reason
      : new DOMException('signal is aborted without reason', 'AbortError');
    const dependents = state.dependents;
    state.dependents = newList();
    const toAbort = newList();

    for (let i = 0; i < dependents.length; i++) {
      const dependent = linkTarget(dependents[i]);

      if (dependent !== undefined && !dependent.aborted) {
        dependent.aborted = true;
        dependent.reason = state.reason;
        listAppend(toAbort, dependent);
      }
    }

    runAbortSteps(state);

    for (let i = 0; i < toAbort.length; i++) {
      runAbortSteps(toAbort[i]);
    }
  }

  // The DOM "run the abort steps": the abort algorithms, then a trusted
  // "abort" event.
  function runAbortSteps(state) {
    const algorithms = state.algorithms;
    state.algorithms = newList();

    for (let i = 0; i < algorithms.length; i++) {
      algorithms[i].run();
    }

    updateRetention(state);
    const event = new Event('abort');
    const eventState = eventStateOf(event);
    eventState.isTrusted = true;
    dispatch(state.signal, targetListeners(state.signal), event, eventState);
  }

  // WebIDL [EnforceRange] unsigned long long.
  function toEnforcedUnsignedLongLong(value, where) {
    let x = +value;

    if (x !== x || x === Infinity || x === -Infinity) {
      throw typeError(`${where}: the value is not a finite number.`);
    }

    x = MathTrunc(x);

    if (x < 0 || x > 9007199254740991) {
      throw typeError(`${where}: the value is out of range.`);
    }

    return x === 0 ? 0 : x;
  }

  // WebIDL sequence<AbortSignal>: any iterable, read with its own
  // iterator (the WebIDL "create a sequence from an iterable" steps).
  function toSignalSequence(value, where) {
    if (!isObject(value)) {
      throw typeError(`${where}: parameter 1 is not an iterable object.`);
    }

    const method = value[SymbolIterator];

    if (typeof method !== 'function') {
      throw typeError(`${where}: parameter 1 is not an iterable object.`);
    }

    const iterator = ReflectApply(method, value, []);

    if (!isObject(iterator)) {
      throw typeError(`${where}: the iterator is not an object.`);
    }

    const next = iterator.next;
    const items = newList();

    for (;;) {
      const result = ReflectApply(next, iterator, []);

      if (!isObject(result)) {
        throw typeError(`${where}: the iterator result is not an object.`);
      }

      if (result.done) {
        return items;
      }

      const item = result.value;

      if (signalStatus(item) === kNotASignal) {
        throw typeError(`${where}: element ${items.length} is not an AbortSignal.`);
      }

      listAppend(items, item);
    }
  }

  // Only this file can make an AbortSignal: `new AbortSignal()` is a
  // TypeError, as the standard says.
  const signalToken = ObjectFreeze({ __proto__: null });

  function dependentSignal(inputs) {
    const result = createSignal();
    const state = signalStateOf(result);

    for (let i = 0; i < inputs.length; i++) {
      const input = signalStateOf(inputs[i]);

      if (input !== undefined ? input.aborted : signalStatus(inputs[i]) === kSignalAborted) {
        state.aborted = true;
        state.reason = input !== undefined ? input.reason : foreignSignalReason(inputs[i]);
        return result;
      }
    }

    state.dependent = true;

    for (let i = 0; i < inputs.length; i++) {
      const input = signalStateOf(inputs[i]);

      if (input === undefined) {
        linkForeign(state, inputs[i]);
      } else if (!input.dependent) {
        linkLocal(state, input);
      } else {
        // A dependent's own sources, never the dependent itself.
        for (let j = 0; j < input.links.length; j++) {
          const link = input.links[j];

          if (link.foreign !== undefined) {
            linkForeign(state, link.foreign);
          } else {
            const source = WeakRefDeref(link.source);

            if (source !== undefined) {
              linkLocal(state, source);
            }
          }
        }
      }
    }

    return result;
  }

  function createSignal() {
    return new AbortSignal(signalToken);
  }

  // Not `extends EventTarget`: `super()` would call whatever the
  // constructor's prototype is at that moment, which user code can change,
  // and AbortSignal.timeout and AbortSignal.any must not run user code
  // there. The prototype chain is set below instead.
  // AbortSignal -> its internal record.
  const signalStates = new WeakMapCtor();
  signalStateOf = (value) => WeakMapGet(signalStates, value);

  class AbortSignal {
    constructor(token = undefined) {
      if (token !== signalToken) {
        throw typeError('Illegal constructor.');
      }

      const self = platformObject(new.target, AbortSignal.prototype);
      WeakMapSet(eventTargets, self, new MapCtor());
      WeakMapSet(signalStates, self, {
        __proto__: null,
        signal: self,
        aborted: false,
        reason: undefined,
        algorithms: newList(),
        algorithmsPruneAt: 32,
        // As a source: links to the signals that depend on this one.
        dependents: newList(),
        dependentsPruneAt: 32,
        // As a dependent (AbortSignal.any): links to its sources.
        dependent: false,
        links: newList(),
        retained: false,
      });
      return self;
    }

    static abort(reason = undefined) {
      const signal = createSignal();
      signalAbort(signalStateOf(signal), reason);
      return signal;
    }

    // The timer does not keep the program running (as in Node and Deno).
    static timeout(milliseconds) {
      requireArguments(arguments.length, 1, 'AbortSignal.timeout');
      const delay = toEnforcedUnsignedLongLong(milliseconds, 'AbortSignal.timeout');
      const signal = createSignal();
      const state = signalStateOf(signal);
      scheduleTimeout(() => signalAbort(state, new DOMException('signal timed out', 'TimeoutError')),
                      delay);
      return signal;
    }

    // The DOM "create a dependent abort signal" steps.
    static any(signals) {
      requireArguments(arguments.length, 1, 'AbortSignal.any');
      const inputs = toSignalSequence(signals, 'AbortSignal.any');
      return dependentSignal(inputs);
    }

    get aborted() {
      const state = signalStateOf(this);
      return state !== undefined ? state.aborted : notBranded('AbortSignal', 'aborted', this, arguments);
    }

    get reason() {
      const state = signalStateOf(this);
      return state !== undefined ? state.reason : notBranded('AbortSignal', 'reason', this, arguments);
    }

    throwIfAborted() {
      const state = signalStateOf(this);

      if (state === undefined) {
        return notBranded('AbortSignal', 'throwIfAborted', this, arguments);
      }

      if (state.aborted) {
        throw state.reason;
      }
    }

    get onabort() {
      return signalStateOf(this) !== undefined ? getEventHandler(this, 'abort')
                                               : notBranded('AbortSignal', 'onabort', this, arguments);
    }

    set onabort(value) {
      if (signalStateOf(this) === undefined) {
        return notBranded('AbortSignal', 'onabort=', this, arguments);
      }

      setEventHandler(this, 'abort', value);
    }
  }

  ObjectSetPrototypeOf(AbortSignal, EventTarget);
  ObjectSetPrototypeOf(AbortSignal.prototype, EventTarget.prototype);
  defineInterface(AbortSignal, 'AbortSignal', undefined);

  // Hidden members, for the same code in another compartment (signalStatus
  // and the rest, through `forward`). They never throw.
  members['AbortSignal.~status'] = function () {
    const state = signalStateOf(this);
    return state === undefined ? kNotASignal : state.aborted ? kSignalAborted : kSignalNotAborted;
  };

  members['AbortSignal.~reason'] = function () {
    const state = signalStateOf(this);
    return state === undefined ? undefined : state.reason;
  };

  members['AbortSignal.~follow'] = function (algorithm) {
    const state = signalStateOf(this);

    if (state !== undefined && typeof algorithm === 'function') {
      addAlgorithm(state, () => {
        try {
          ReflectApply(algorithm, undefined, []);
        } catch (error) {
          reportException(error, 0);
        }
      }, undefined);
    }
  };

  // AbortController -> its signal.
  const controllerSignals = new WeakMapCtor();

  class AbortController {
    constructor() {
      const self = platformObject(new.target, AbortController.prototype);
      WeakMapSet(controllerSignals, self, createSignal());
      return self;
    }

    get signal() {
      const signal = WeakMapGet(controllerSignals, this);
      return signal !== undefined ? signal : notBranded('AbortController', 'signal', this, arguments);
    }

    abort(reason = undefined) {
      const signal = WeakMapGet(controllerSignals, this);

      if (signal === undefined) {
        return notBranded('AbortController', 'abort', this, arguments);
      }

      signalAbort(signalStateOf(signal), reason);
    }
  }

  defineInterface(AbortController, 'AbortController', undefined);

  // Phase 10.8: writable streams. Capture AbortController after initialization.
  // ------------------------------------------------------------------
  // Phase 10.8: writable streams with default controllers.
  // ------------------------------------------------------------------

  const writableStates = new WeakMapCtor();
  const defaultWriters = new WeakMapCtor();
  const writableControllers = new WeakMapCtor();
  const writableAbort = uncurryThis(AbortController.prototype.abort);
  const writableSignal = uncurryThis(
    ObjectGetOwnPropertyDescriptor(AbortController.prototype, 'signal').get);

  function rejectedPromise(reason) {
    return new PromiseCtor((resolve, reject) => reject(reason));
  }

  function rejectWriterPromise(writer, key, reason) {
    if (writer[key].settled) {
      writer[key] = streamPromise();
    }
    const request = writer[key];
    request.settled = true;
    request.reject(reason);
    observeRejection(request.promise);
  }

  function resolveWriterPromise(request) {
    request.settled = true;
    request.resolve(undefined);
  }

  function updateWritableReady(state) {
    const writer = state.writer;
    if (writer === undefined || state.status !== 'writable') {
      return;
    }
    if (state.closing !== undefined || state.mark > state.total) {
      if (!writer.ready.settled) {
        resolveWriterPromise(writer.ready);
      }
    } else if (writer.ready.settled) {
      writer.ready = streamPromise();
    }
  }

  function clearWritableAlgorithms(state) {
    state.sink = state.write = state.close = state.abort = state.size = undefined;
  }

  function errorWritable(state, reason) {
    if (state.status !== 'writable') {
      return;
    }
    state.status = 'erroring';
    state.reason = reason;
    if (state.writer !== undefined) {
      rejectWriterPromise(state.writer, 'ready', reason);
    }
    advanceWritable(state);
  }

  async function finishWritableError(state) {
    state.status = 'errored';
    while (state.queue.length) {
      queueTake(state.queue).reject(state.reason);
    }
    state.total = 0;
    const { abort, sink, abortRequest } = state;
    state.abortRequest = undefined;
    clearWritableAlgorithms(state);

    if (abortRequest !== undefined) {
      if (abortRequest.alreadyErroring) {
        abortRequest.reject(state.reason);
      } else {
        try {
          if (abort !== undefined) {
            await ReflectApply(abort, sink, [abortRequest.reason]);
          }
          abortRequest.resolve(undefined);
        } catch (error) {
          abortRequest.reject(error);
        }
      }
    }

    if (state.closing !== undefined) {
      state.closing.reject(state.reason);
      state.closing = undefined;
    }
    if (state.writer !== undefined) {
      rejectWriterPromise(state.writer, 'closed', state.reason);
    }
  }

  // Keep the active write in the queue until its sink promise settles.
  // The busy flag also prevents reentrant sink callbacks from advancing it.
  async function advanceWritable(state) {
    if (!state.started || state.busy) {
      return;
    }
    state.busy = true;
    while (state.status === 'writable' && state.queue.length) {
      const item = state.queue[state.queue.first];
      try {
        await (state.write === undefined ? undefined :
          ReflectApply(state.write, state.sink, [item.chunk, state.controller]));
      } catch (error) {
        queueTake(state.queue);
        item.reject(error);
        errorWritable(state, error);
        break;
      }
      queueTake(state.queue);
      state.total = state.queue.length ? streamMax(0, state.total - item.size) : 0;
      item.resolve(undefined);
      updateWritableReady(state);
    }

    if (state.status === 'writable' && state.closing !== undefined) {
      const request = state.closing;
      const { close, sink } = state;
      clearWritableAlgorithms(state);
      try {
        await (close === undefined ? undefined : ReflectApply(close, sink, []));
        request.resolve(undefined);
        state.closing = undefined;
        state.status = 'closed';
        state.reason = undefined;
        if (state.abortRequest !== undefined) {
          state.abortRequest.resolve(undefined);
          state.abortRequest = undefined;
        }
        if (state.writer !== undefined) {
          resolveWriterPromise(state.writer.closed);
        }
      } catch (error) {
        request.reject(error);
        state.closing = undefined;
        if (state.abortRequest !== undefined) {
          state.abortRequest.reject(error);
          state.abortRequest = undefined;
        }
        errorWritable(state, error);
      }
    }

    if (state.status === 'erroring') {
      await finishWritableError(state);
    }
    state.busy = false;
  }

  async function startWritable(state, result) {
    try {
      await result;
    } catch (error) {
      errorWritable(state, error);
    }
    state.started = true;
    advanceWritable(state);
  }

  function abortWritable(state, reason) {
    if (state.status === 'closed' || state.status === 'errored') {
      return new PromiseCtor(resolve => resolve(undefined));
    }
    writableAbort(state.abortController, reason);
    // Dispatching the abort event can synchronously change the stream.
    if (state.status === 'closed' || state.status === 'errored') {
      return new PromiseCtor(resolve => resolve(undefined));
    }
    if (state.abortRequest !== undefined) {
      return state.abortRequest.promise;
    }
    const request = streamPromise();
    request.alreadyErroring = state.status === 'erroring';
    request.reason = request.alreadyErroring ? undefined : reason;
    state.abortRequest = request;
    if (!request.alreadyErroring) {
      errorWritable(state, reason);
    }
    return request.promise;
  }

  function closeWritable(state) {
    if (state.closing !== undefined || state.status === 'closed' ||
        state.status === 'errored') {
      return rejectedPromise(typeError('The stream cannot be closed.'));
    }
    const request = streamPromise();
    state.closing = request;
    updateWritableReady(state);
    advanceWritable(state);
    return request.promise;
  }

  function writeChunk(writer, chunk) {
    const state = writer.stream;
    let size = 1;
    try {
      if (state.size !== undefined) {
        size = +ReflectApply(state.size, undefined, [chunk]);
      }
    } catch (error) {
      errorWritable(state, error);
    }
    // A size callback can release the writer or change the stream state.
    if (writer.stream !== state) {
      return rejectedPromise(typeError('The writer has been released.'));
    }
    if (state.status === 'errored') {
      return rejectedPromise(state.reason);
    }
    if (state.closing !== undefined || state.status === 'closed') {
      return rejectedPromise(typeError('The stream cannot accept chunks.'));
    }
    if (state.status === 'erroring') {
      return rejectedPromise(state.reason);
    }
    const request = streamPromise();
    if (!streamIsFinite(size) || size < 0) {
      const error = rangeError('Invalid chunk size.');
      request.reject(error);
      errorWritable(state, error);
      return request.promise;
    }
    request.chunk = chunk;
    request.size = size;
    queuePut(state.queue, request);
    state.total += size;
    updateWritableReady(state);
    advanceWritable(state);
    return request.promise;
  }

  class WritableStreamDefaultController {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get signal() {
      const state = WeakMapGet(writableControllers, this);
      if (state === undefined) {
        return notBranded('WritableStreamDefaultController', 'signal', this, arguments);
      }
      return writableSignal(state.abortController);
    }

    error(reason = undefined) {
      const state = WeakMapGet(writableControllers, this);
      if (state === undefined) {
        return notBranded('WritableStreamDefaultController', 'error', this, arguments);
      }
      if (state.status === 'writable') {
        clearWritableAlgorithms(state);
        errorWritable(state, reason);
      }
    }
  }

  defineInterface(WritableStreamDefaultController, 'WritableStreamDefaultController', undefined);

  class WritableStreamDefaultWriter {
    constructor(stream) {
      const state = WeakMapGet(writableStates, stream);
      if (state === undefined || state.writer !== undefined) {
        throw typeError('Expected an unlocked writable stream.');
      }
      const self = platformObject(new.target, WritableStreamDefaultWriter.prototype);
      const writer = {
        __proto__: null, stream: state, ready: streamPromise(), closed: streamPromise(),
      };
      WeakMapSet(defaultWriters, self, writer);
      state.writer = writer;
      if (state.status === 'closed') {
        resolveWriterPromise(writer.ready);
        resolveWriterPromise(writer.closed);
      } else if (state.status === 'writable') {
        updateWritableReady(state);
      } else {
        rejectWriterPromise(writer, 'ready', state.reason);
        if (state.status === 'errored') {
          rejectWriterPromise(writer, 'closed', state.reason);
        }
      }
      return self;
    }

    get closed() {
      const writer = WeakMapGet(defaultWriters, this);
      return writer === undefined
        ? rejectedPromise(typeError('Invalid writer.')) : writer.closed.promise;
    }

    get ready() {
      const writer = WeakMapGet(defaultWriters, this);
      return writer === undefined
        ? rejectedPromise(typeError('Invalid writer.')) : writer.ready.promise;
    }

    get desiredSize() {
      const writer = WeakMapGet(defaultWriters, this);
      if (writer === undefined) {
        return notBranded('WritableStreamDefaultWriter', 'desiredSize', this, arguments);
      }
      const state = writer.stream;
      if (state === undefined) {
        throw typeError('The writer has been released.');
      }
      return state.status === 'writable' ? state.mark - state.total :
        state.status === 'closed' ? 0 : null;
    }

    abort(reason = undefined) {
      const writer = WeakMapGet(defaultWriters, this);
      return writer === undefined || writer.stream === undefined
        ? rejectedPromise(typeError('Expected an active writer.'))
        : abortWritable(writer.stream, reason);
    }

    close() {
      const writer = WeakMapGet(defaultWriters, this);
      return writer === undefined || writer.stream === undefined
        ? rejectedPromise(typeError('Expected an active writer.'))
        : closeWritable(writer.stream);
    }

    write(chunk = undefined) {
      const writer = WeakMapGet(defaultWriters, this);
      return writer === undefined || writer.stream === undefined
        ? rejectedPromise(typeError('Expected an active writer.'))
        : writeChunk(writer, chunk);
    }

    releaseLock() {
      const writer = WeakMapGet(defaultWriters, this);
      if (writer === undefined) {
        return notBranded('WritableStreamDefaultWriter', 'releaseLock', this, arguments);
      }
      if (writer.stream !== undefined) {
        const error = typeError('The writer has been released.');
        rejectWriterPromise(writer, 'ready', error);
        rejectWriterPromise(writer, 'closed', error);
        writer.stream.writer = writer.stream = undefined;
      }
    }
  }

  defineInterface(WritableStreamDefaultWriter, 'WritableStreamDefaultWriter', undefined);

  class WritableStream {
    constructor(underlyingSink = undefined, strategy = undefined) {
      const sink = toDictionary(underlyingSink, 'WritableStream') ?? ObjectCreate(null);
      const abort = streamCallback(sink.abort, 'abort');
      const close = streamCallback(sink.close, 'close');
      const start = streamCallback(sink.start, 'start');
      const type = sink.type;
      const write = streamCallback(sink.write, 'write');
      if (type !== undefined) {
        throw rangeError('Only default writable streams are supported.');
      }
      const { highWaterMark, size } = streamStrategy(strategy, 1);
      const self = platformObject(new.target, WritableStream.prototype);
      const controller = platformObject(undefined, WritableStreamDefaultController.prototype);
      const state = {
        __proto__: null, sink, controller, abort, close, write, size, mark: highWaterMark,
        abortController: new AbortController(), queue: streamQueue(), total: 0,
        status: 'writable', started: false, busy: false, writer: undefined,
        closing: undefined, abortRequest: undefined, reason: undefined,
      };
      WeakMapSet(writableStates, self, state);
      WeakMapSet(writableControllers, controller, state);
      startWritable(state, start === undefined ? undefined : ReflectApply(start, sink, [controller]));
      return self;
    }

    get locked() {
      const state = WeakMapGet(writableStates, this);
      return state === undefined
        ? notBranded('WritableStream', 'locked', this, arguments) : state.writer !== undefined;
    }

    abort(reason = undefined) {
      const state = WeakMapGet(writableStates, this);
      return state === undefined || state.writer !== undefined
        ? rejectedPromise(typeError('Expected an unlocked writable stream.'))
        : abortWritable(state, reason);
    }

    close() {
      const state = WeakMapGet(writableStates, this);
      return state === undefined || state.writer !== undefined
        ? rejectedPromise(typeError('Expected an unlocked writable stream.'))
        : closeWritable(state);
    }

    getWriter() {
      if (WeakMapGet(writableStates, this) === undefined) {
        return notBranded('WritableStream', 'getWriter', this, arguments);
      }
      return new WritableStreamDefaultWriter(this);
    }
  }

  defineInterface(WritableStream, 'WritableStream', undefined);

  // ------------------------------------------------------------------
  // Phase 10.8: transform streams with default controllers.
  // ------------------------------------------------------------------

  const transformStates = new WeakMapCtor();
  const transformControllers = new WeakMapCtor();
  const transformDesiredSize = uncurryThis(
    ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultController.prototype, 'desiredSize').get);

  function clearTransformAlgorithms(state) {
    state.transformer = state.transform = state.flush = state.cancel = undefined;
  }

  function setTransformBackpressure(state, backpressure) {
    if (state.backpressure === backpressure) {
      return;
    }
    state.change.resolve(undefined);
    state.change = streamPromise();
    state.backpressure = backpressure;
  }

  function errorTransformWritable(state, reason) {
    clearTransformAlgorithms(state);
    errorWritable(state.output, reason);
    setTransformBackpressure(state, false);
  }

  function errorTransform(state, reason) {
    endReadable(state.input, true, reason);
    errorTransformWritable(state, reason);
  }

  function enqueueTransform(state, chunk) {
    const input = state.input;
    if (input.status !== 'readable' || input.closing) {
      throw typeError('The transform stream cannot accept chunks.');
    }
    try {
      enqueueReadable(input.controller, chunk);
    } catch (error) {
      errorTransformWritable(state, error);
      throw error;
    }

    // Outstanding reads constitute demand even at a zero high water mark.
    if (!input.reads.length && input.mark <= input.total) {
      setTransformBackpressure(state, true);
    }
  }

  async function writeTransform(state, chunk) {
    if (state.backpressure) {
      await state.change.promise;
    }
    if (state.output.status !== 'writable') {
      throw state.output.reason;
    }
    try {
      if (state.transform === undefined) {
        enqueueTransform(state, chunk);
      } else {
        await ReflectApply(state.transform, state.transformer, [chunk, state.controller]);
      }
    } catch (error) {
      errorTransform(state, error);
      throw error;
    }
  }

  async function finishTransform(state, operation, reason, request) {
    const { transformer, flush, cancel, input, output } = state;
    clearTransformAlgorithms(state);
    try {
      if (operation === 'close') {
        if (flush !== undefined) {
          await ReflectApply(flush, transformer, [state.controller]);
        }
        if (input.status === 'errored') {
          throw input.reason;
        }
        if (input.status === 'readable' && !input.closing) {
          closeReadable(input.controller);
        }
      } else {
        if (cancel !== undefined) {
          await ReflectApply(cancel, transformer, [reason]);
        }
        if (operation === 'abort') {
          if (input.status === 'errored') {
            throw input.reason;
          }
          endReadable(input, true, reason);
        } else {
          if (output.status === 'errored' || output.status === 'erroring') {
            throw output.reason;
          }
          errorWritable(output, reason);
        }
      }
      request.resolve(undefined);
    } catch (error) {
      errorTransform(state, error);
      request.reject(error);
    } finally {
      setTransformBackpressure(state, false);
    }
  }

  // Publish the shared completion promise before invoking user callbacks.
  function finishTransformOnce(state, operation, reason) {
    if (state.finish === undefined) {
      state.finish = streamPromise();
      finishTransform(state, operation, reason, state.finish);
    }
    return state.finish.promise;
  }

  class TransformStreamDefaultController {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get desiredSize() {
      const state = WeakMapGet(transformControllers, this);
      if (state === undefined) {
        return notBranded('TransformStreamDefaultController', 'desiredSize', this, arguments);
      }
      return transformDesiredSize(state.input.controller);
    }

    enqueue(chunk = undefined) {
      const state = WeakMapGet(transformControllers, this);
      if (state === undefined) {
        return notBranded('TransformStreamDefaultController', 'enqueue', this, arguments);
      }
      enqueueTransform(state, chunk);
    }

    error(reason = undefined) {
      const state = WeakMapGet(transformControllers, this);
      if (state === undefined) {
        return notBranded('TransformStreamDefaultController', 'error', this, arguments);
      }
      errorTransform(state, reason);
    }

    terminate() {
      const state = WeakMapGet(transformControllers, this);
      if (state === undefined) {
        return notBranded('TransformStreamDefaultController', 'terminate', this, arguments);
      }
      const input = state.input;
      if (input.status === 'readable' && !input.closing) {
        closeReadable(input.controller);
      }
      errorTransformWritable(state, typeError('The transform stream was terminated.'));
    }
  }

  defineInterface(TransformStreamDefaultController, 'TransformStreamDefaultController', undefined);

  class TransformStream {
    constructor(transformer = undefined, writableStrategy = undefined, readableStrategy = undefined) {
      const options = toDictionary(transformer, 'TransformStream') ?? ObjectCreate(null);
      const cancel = streamCallback(options.cancel, 'cancel');
      const flush = streamCallback(options.flush, 'flush');
      const readableType = options.readableType;
      const start = streamCallback(options.start, 'start');
      const transform = streamCallback(options.transform, 'transform');
      const writableType = options.writableType;
      const writableOptions = streamStrategy(writableStrategy, 1);
      const readableOptions = streamStrategy(readableStrategy, 0);
      if (readableType !== undefined || writableType !== undefined) {
        throw rangeError('Only default transform streams are supported.');
      }

      const self = platformObject(new.target, TransformStream.prototype);
      const controller = platformObject(undefined, TransformStreamDefaultController.prototype);
      const started = streamPromise();
      const state = {
        __proto__: null, transformer: options, controller, transform, flush, cancel,
        backpressure: true, change: streamPromise(), finish: undefined,
      };
      WeakMapSet(transformStates, self, state);
      WeakMapSet(transformControllers, controller, state);

      state.writable = new WritableStream({
        __proto__: null,
        start() {
          return started.promise;
        },
        write(chunk) {
          return writeTransform(state, chunk);
        },
        close() {
          return finishTransformOnce(state, 'close', undefined);
        },
        abort(reason) {
          return finishTransformOnce(state, 'abort', reason);
        },
      }, writableOptions);
      state.output = WeakMapGet(writableStates, state.writable);

      state.readable = new ReadableStream({
        __proto__: null,
        start() {
          return started.promise;
        },
        pull() {
          setTransformBackpressure(state, false);
          return state.change.promise;
        },
        cancel(reason) {
          return finishTransformOnce(state, 'cancel', reason);
        },
      }, readableOptions);
      state.input = WeakMapGet(readableStates, state.readable);

      // The writable sink's abort callback runs after the active write.
      // Wake a blocked write when abort begins so both can settle.
      signalFollow(writableSignal(state.output.abortController), () => {
        setTransformBackpressure(state, false);
      }, undefined);

      try {
        started.resolve(start === undefined ? undefined : ReflectApply(start, options, [controller]));
      } catch (error) {
        started.reject(error);
        clearTransformAlgorithms(state);
        throw error;
      }
      return self;
    }

    get readable() {
      const state = WeakMapGet(transformStates, this);
      return state === undefined
        ? notBranded('TransformStream', 'readable', this, arguments) : state.readable;
    }

    get writable() {
      const state = WeakMapGet(transformStates, this);
      return state === undefined
        ? notBranded('TransformStream', 'writable', this, arguments) : state.writable;
    }
  }

  defineInterface(TransformStream, 'TransformStream', undefined);

  // The private reader and writer hold both locks until shutdown completes.
  const unlockWriter = uncurryThis(WritableStreamDefaultWriter.prototype.releaseLock);

  function beginPipe(source, destination, options) {
    const input = WeakMapGet(readableStates, source);
    const output = WeakMapGet(writableStates, destination);
    if (input === undefined || output === undefined) {
      throw typeError('Expected a readable source and a writable destination.');
    }
    const dictionary = toDictionary(options, 'StreamPipeOptions') ?? ObjectCreate(null);
    const preventAbort = !!dictionary.preventAbort;
    const preventCancel = !!dictionary.preventCancel;
    const preventClose = !!dictionary.preventClose;
    const signal = dictionary.signal;
    if (signal !== undefined && signalStatus(signal) === kNotASignal) {
      throw typeError('Expected an AbortSignal.');
    }
    if (input.reader !== undefined || output.writer !== undefined) {
      throw typeError('Cannot pipe a locked stream.');
    }
    input.disturbed = true;
    const reader = WeakMapGet(defaultReaders, new ReadableStreamDefaultReader(source));
    const writerObject = new WritableStreamDefaultWriter(destination);
    const writer = WeakMapGet(defaultWriters, writerObject);
    const completion = streamPromise();
    const subscription = { __proto__: null, removed: false, run: undefined };
    let stopping = false;
    let reading = false;
    let writing;

    async function shutdown(kind, reason) {
      if (stopping) {
        return;
      }
      stopping = true;
      subscription.removed = true;
      subscription.run = undefined;
      try {
        if (writing !== undefined) {
          await observeRejection(writing);
        }
        if (kind === 'close') {
          if (!preventClose) {
            await closeWritable(output);
          }
        } else {
          const abort = kind !== 'destination' && !preventAbort && output.status === 'writable'
            ? abortWritable(output, reason) : undefined;
          const cancel = kind !== 'source' && !preventCancel && input.status === 'readable'
            ? cancelReadable(input, reason) : undefined;
          // Start both shutdown actions before observing either result.
          if (cancel !== undefined) {
            observeRejection(cancel);
          }
          if (abort !== undefined) {
            await abort;
          }
          if (cancel !== undefined) {
            await cancel;
          }
        }
      } catch (error) {
        kind = 'error';
        reason = error;
      }
      releaseReader(reader);
      unlockWriter(writerObject);
      if (kind === 'close') {
        completion.resolve(undefined);
      } else {
        completion.reject(reason);
      }
    }

    async function observeEnd(promise, kind) {
      try {
        await promise;
        if (kind === 'destination') {
          shutdown(kind, typeError('The destination closed before the source.'));
        } else if (!reading) {
          shutdown('close');
        }
      } catch (error) {
        shutdown(kind, error);
      }
    }

    async function pump() {
      try {
        while (!stopping) {
          await writer.ready.promise;
          if (stopping) {
            return;
          }
          reading = true;
          const result = await readChunk(reader);
          if (stopping) {
            return;
          }
          if (result.done) {
            shutdown('close');
            return;
          }
          // Publish the write completion before invoking a reentrant sink.
          const current = streamPromise();
          writing = current.promise;
          reading = false;
          try {
            await writeChunk(writer, result.value);
          } finally {
            current.resolve(undefined);
            writing = undefined;
          }
        }
      } catch (error) {
        shutdown(reading ? 'source' : 'destination', error);
      }
    }

    if (signal !== undefined) {
      const local = signalStateOf(signal);
      subscription.run = () => shutdown('abort', local === undefined ? foreignSignalReason(signal) : local.reason);
      if (signalStatus(signal) === kSignalAborted) {
        subscription.run();
      } else {
        signalFollow(signal, makePipeAbortHandler(subscription), subscription);
      }
    }
    if (!stopping) {
      if (output.closing !== undefined || output.status === 'closed') {
        shutdown('destination', typeError('The destination is closing.'));
      } else {
        observeEnd(reader.closed.promise, 'source');
        observeEnd(writer.closed.promise, 'destination');
        pump();
      }
    }
    return completion.promise;
  }

  // A long-lived signal must not retain a completed pipe's streams.
  function makePipeAbortHandler(subscription) {
    return () => {
      if (!subscription.removed) {
        subscription.run();
      }
    };
  }

  // Stream a fixed-size output block at a time. The input is snapshotted
  // before any await, including when a compressed chunk expands many times.
  function compressionInterface(name, decompress) {
    const records = new WeakMapCtor();
    class Codec {
      constructor(format) {
        const encoding = `${format}`;
        const bits = encoding === 'gzip' ? 31 : encoding === 'deflate' ? 15
          : encoding === 'deflate-raw' ? -15 : 0;
        if (!bits) {
          throw typeError('Unsupported compression format.');
        }
        const self = platformObject(new.target, Codec.prototype);
        let handle = openCompression(decompress, bits);
        let ended = false;

        async function processBlock(buffer, controller, finish) {
          const state = WeakMapGet(transformControllers, controller);
          const length = bufferLength(buffer);
          let offset = 0;
          if (ended && length !== 0) {
            throw typeError('Unexpected data after the compressed stream.');
          }
          while (!ended) {
            const input = new Uint8ArrayCtor(buffer, offset, MathMin(65536, length - offset));
            const output = new ArrayBufferCtor(32768);
            const result = compressionStep(handle, input, output, finish);
            if (result === null) {
              handle = undefined;
              throw typeError('Invalid or incomplete compression stream.');
            }
            offset += result[0];
            const written = result[1];
            ended = result[2];
            if (ended) {
              handle = undefined;
              if (offset !== length) {
                throw typeError('Unexpected data after the compressed stream.');
              }
            }
            if (written !== 0) {
              enqueueTransform(state, new Uint8ArrayCtor(written === 32768 ? output : moveBuffer(output, written)));
            }
            if (ended || (!finish && offset === length && written < 32768)) {
              return;
            }
            if (state.backpressure) {
              await state.change.promise;
              if (state.output.status !== 'writable' || state.input.status !== 'readable') {
                throw state.output.reason;
              }
            }
          }
        }

        const transform = new TransformStream({
          __proto__: null,
          transform(chunk, controller) {
            if (!isBufferSource(chunk)) {
              throw typeError('Expected a buffer source.');
            }
            return processBlock(copyBufferSource(chunk), controller, false);
          },
          flush(controller) {
            return processBlock(new ArrayBufferCtor(0), controller, true);
          },
          cancel() {
            handle = undefined;
          },
        });
        const { readable, writable } = WeakMapGet(transformStates, transform);
        WeakMapSet(records, self, { __proto__: null, readable, writable });
        return self;
      }

      get readable() {
        return streamProperty(records, this, name, 'readable', arguments);
      }

      get writable() {
        return streamProperty(records, this, name, 'writable', arguments);
      }
    }
    ObjectDefineProperty(Codec, 'name', { value: name, configurable: true });
    defineInterface(Codec, name, undefined);
  }

  compressionInterface('CompressionStream', false);
  compressionInterface('DecompressionStream', true);

  // Encoding streams reuse the decoder's partial sequence and BOM state.
  const decoderStreams = new WeakMapCtor();
  const encoderStreams = new WeakMapCtor();
  const decodeStreamChunk = uncurryThis(TextDecoder.prototype.decode);

  function streamProperty(records, receiver, name, property, args) {
    const record = WeakMapGet(records, receiver);
    return record === undefined ? notBranded(name, property, receiver, args) : record[property];
  }

  class TextDecoderStream {
    constructor(label = undefined, options = undefined) {
      const decoder = new TextDecoder(label, options);
      const settings = WeakMapGet(textDecoders, decoder);
      const self = platformObject(new.target, TextDecoderStream.prototype);
      const stream = new TransformStream({
        __proto__: null,
        transform(chunk, controller) {
          if (!isBufferSource(chunk)) {
            throw typeError('Expected bytes for TextDecoderStream.');
          }
          const text = decodeStreamChunk(decoder, chunk, { __proto__: null, stream: true });
          if (text.length) {
            enqueueTransform(WeakMapGet(transformControllers, controller), text);
          }
        },
        flush(controller) {
          const text = decodeStreamChunk(decoder);
          if (text.length) {
            enqueueTransform(WeakMapGet(transformControllers, controller), text);
          }
        },
      });
      const { readable, writable } = WeakMapGet(transformStates, stream);
      WeakMapSet(decoderStreams, self, {
        __proto__: null, readable, writable, encoding: settings.name,
        fatal: settings.fatal, ignoreBOM: settings.ignoreBOM,
      });
      return self;
    }

    get encoding() {
      return streamProperty(decoderStreams, this, 'TextDecoderStream', 'encoding', arguments);
    }

    get fatal() {
      return streamProperty(decoderStreams, this, 'TextDecoderStream', 'fatal', arguments);
    }

    get ignoreBOM() {
      return streamProperty(decoderStreams, this, 'TextDecoderStream', 'ignoreBOM', arguments);
    }

    get readable() {
      return streamProperty(decoderStreams, this, 'TextDecoderStream', 'readable', arguments);
    }

    get writable() {
      return streamProperty(decoderStreams, this, 'TextDecoderStream', 'writable', arguments);
    }
  }

  defineInterface(TextDecoderStream, 'TextDecoderStream', undefined);

  class TextEncoderStream {
    constructor() {
      const self = platformObject(new.target, TextEncoderStream.prototype);
      let pending = '';
      const stream = new TransformStream({
        __proto__: null,
        transform(chunk, controller) {
          // A leading surrogate at a chunk boundary can pair with the next
          // chunk. Keep it until another code unit or end of input arrives.
          let text = pending + `${chunk}`;
          const last = StringPrototypeCodePointAt(text, text.length - 1);
          pending = '';
          if (last >= 0xd800 && last <= 0xdbff) {
            pending = StringPrototypeSlice(text, -1);
            text = StringPrototypeSlice(text, 0, -1);
          }
          if (text.length) {
            enqueueTransform(WeakMapGet(transformControllers, controller), utf8Encode(text));
          }
        },
        flush(controller) {
          if (pending.length) {
            enqueueTransform(WeakMapGet(transformControllers, controller), utf8Encode(pending));
          }
        },
      });
      const { readable, writable } = WeakMapGet(transformStates, stream);
      WeakMapSet(encoderStreams, self, { __proto__: null, readable, writable, encoding: 'utf-8' });
      return self;
    }

    get encoding() {
      return streamProperty(encoderStreams, this, 'TextEncoderStream', 'encoding', arguments);
    }

    get readable() {
      return streamProperty(encoderStreams, this, 'TextEncoderStream', 'readable', arguments);
    }

    get writable() {
      return streamProperty(encoderStreams, this, 'TextEncoderStream', 'writable', arguments);
    }
  }

  defineInterface(TextEncoderStream, 'TextEncoderStream', undefined);



  // ------------------------------------------------------------------
  // structuredClone, MessageEvent, MessageChannel, MessagePort (HTML
  // Standard), Phase 10.4
  // ------------------------------------------------------------------

  function dataCloneError(message) {
    return new DOMException(message, 'DataCloneError');
  }

  // A frozen array of `list`'s items (FrozenArray<T>), made without the
  // array iterator or any setter user code can put on Array.prototype.
  function frozenArray(list) {
    const array = [];

    for (let i = 0; i < list.length; i++) {
      ObjectDefineProperty(array, i, {
        value: list[i], writable: true, enumerable: true, configurable: true,
      });
    }

    return ObjectFreeze(array);
  }

  const emptyPorts = frozenArray(newList());

  // WebIDL sequence<object>, from an iterable whose @@iterator method the
  // caller already read (overload resolution reads it once).
  function toObjectSequence(value, method, where) {
    const iterator = ReflectApply(method, value, []);

    if (!isObject(iterator)) {
      throw typeError(`${where}: the iterator is not an object.`);
    }

    const next = iterator.next;
    const items = newList();

    for (;;) {
      const result = ReflectApply(next, iterator, []);

      if (!isObject(result)) {
        throw typeError(`${where}: the iterator result is not an object.`);
      }

      if (result.done) {
        return items;
      }

      const item = result.value;

      if (!isObject(item)) {
        throw typeError(`${where}: element ${items.length} of the transfer list is not an object.`);
      }

      listAppend(items, item);
    }
  }

  function iteratorMethodOf(value, where) {
    const method = value[SymbolIterator];

    if (method !== undefined && method !== null && typeof method !== 'function') {
      throw typeError(`${where}: the value's Symbol.iterator is not a function.`);
    }

    return method === null ? undefined : method;
  }

  // StructuredSerializeOptions: { sequence<object> transfer = [] }.
  function transferFromOptions(options, where) {
    const dictionary = toDictionary(options, where);

    if (dictionary === undefined) {
      return newList();
    }

    const transfer = dictionary.transfer;

    if (transfer === undefined) {
      return newList();
    }

    if (!isObject(transfer)) {
      throw typeError(`${where}: the 'transfer' option is not a sequence.`);
    }

    const method = iteratorMethodOf(transfer, where);

    if (method === undefined) {
      throw typeError(`${where}: the 'transfer' option is not iterable.`);
    }

    return toObjectSequence(transfer, method, where);
  }

  // The MessagePort records a serialization in progress transfers, and the
  // ones a deserialization in progress adopts (WebApis.cpp calls
  // internals.transferPort and internals.adoptPort from the engine's
  // transfer callbacks, synchronously, inside nativeSerialize and
  // nativeDeserialize).
  let transferringPorts = newList();
  let adoptingPorts = newList();
  let adoptedPorts = newList();

  // Preserve outer state when a getter starts another serialization.
  let writingRecords;
  let readingRecords;

  internals.serializePlatform = (value) => {
    const key = WeakMapGet(cryptoKeys, value);
    const entry = key === undefined ? serializeBlob(value) : { __proto__: null, key: cloneKeyRecord(key) };
    if (entry === undefined) return -1;
    if (writingRecords === undefined) writingRecords = newList();
    const index = writingRecords.length;
    listAppend(writingRecords, entry);
    return index;
  };

  internals.deserializePlatform = (index) => {
    const entry = readingRecords?.[index];
    if (entry === undefined) return null;
    if (entry.key === undefined) return deserializeBlob(entry);
    const value = createPlatformObject(CryptoKey.prototype, kPlatformObject);
    WeakMapSet(cryptoKeys, value, entry.key);
    return value;
  };

  // StructuredSerializeWithTransfer: { handle, ports, records }.
  function serializeMessage(value, transfer, where) {
    const savedRecords = writingRecords;
    writingRecords = undefined;
    const saved = transferringPorts;
    transferringPorts = newList();

    try {
      const handle = nativeSerialize(value, transfer, where);
      return { __proto__: null, handle, ports: transferringPorts, records: writingRecords };
    } finally {
      writingRecords = savedRecords;
      transferringPorts = saved;
    }
  }

  // StructuredDeserializeWithTransfer: the value, and the new MessagePorts
  // (in transfer order) in `out.ports`.
  function deserializeMessage(message, where, out) {
    const savedRecords = readingRecords;
    readingRecords = message.records;
    const savedAdopting = adoptingPorts;
    const savedAdopted = adoptedPorts;
    adoptingPorts = message.ports;
    adoptedPorts = newList();

    try {
      const value = nativeDeserialize(message.handle, where);
      out.ports = adoptedPorts;
      return value;
    } finally {
      readingRecords = savedRecords;
      adoptingPorts = savedAdopting;
      adoptedPorts = savedAdopted;
    }
  }

  // A message nobody will read: the ports it carries are disentangled, so
  // their peers' later messages are dropped instead of piling up.
  function discardMessage(message) {
    for (let i = 0; i < message.ports.length; i++) {
      disentangle(message.ports[i]);
    }
  }

  // structuredClone (HTML Standard).
  const cloneOperations = {
    structuredClone(value, options = undefined) {
      requireArguments(arguments.length, 1, 'structuredClone');
      const transfer = transferFromOptions(options, 'structuredClone');
      const message = serializeMessage(value, transfer, 'structuredClone');
      return deserializeMessage(message, 'structuredClone', { __proto__: null, ports: undefined });
    },
  };

  ObjectDefineProperty(global, 'structuredClone', {
    value: cloneOperations.structuredClone, writable: true, enumerable: true, configurable: true,
  });

  // MessageEvent -> setter of its fields, for events Forge makes itself.
  let setMessageEventFields;

  class MessageEvent extends Event {
    #data;
    #origin;
    #lastEventId;
    #source;
    #ports;

    static #is(value) {
      return isObject(value) && #data in value;
    }

    static {
      setMessageEventFields = (event, data, ports) => {
        event.#data = data;
        event.#ports = ports;
      };
    }

    constructor(type, eventInitDict = undefined) {
      requireArguments(arguments.length, 1, 'MessageEvent constructor');
      super(type, eventInitDict);
      const init = toDictionary(eventInitDict, 'MessageEvent constructor');
      let data = null;
      let lastEventId = '';
      let origin = '';
      let ports = emptyPorts;
      let source = null;

      // MessageEventInit's own members, in lexicographic order.
      if (init !== undefined) {
        const dataValue = init.data;
        data = dataValue === undefined ? null : dataValue;
        const lastEventIdValue = init.lastEventId;
        lastEventId = lastEventIdValue === undefined ? '' : `${lastEventIdValue}`;
        const originValue = init.origin;
        origin = originValue === undefined ? '' : toUSVString(originValue);
        const portsValue = init.ports;
        ports = portsValue === undefined ? emptyPorts
                                         : frozenArray(toPortSequence(portsValue, 'MessageEvent constructor'));
        source = toMessageEventSource(init.source, 'MessageEvent constructor');
      }

      this.#data = data;
      this.#origin = origin;
      this.#lastEventId = lastEventId;
      this.#source = source;
      this.#ports = ports;
    }

    get data() {
      return MessageEvent.#is(this) ? this.#data : notBranded('MessageEvent', 'data', this, arguments);
    }

    get origin() {
      return MessageEvent.#is(this) ? this.#origin : notBranded('MessageEvent', 'origin', this, arguments);
    }

    get lastEventId() {
      return MessageEvent.#is(this) ? this.#lastEventId
                                    : notBranded('MessageEvent', 'lastEventId', this, arguments);
    }

    get source() {
      return MessageEvent.#is(this) ? this.#source : notBranded('MessageEvent', 'source', this, arguments);
    }

    get ports() {
      return MessageEvent.#is(this) ? this.#ports : notBranded('MessageEvent', 'ports', this, arguments);
    }

    initMessageEvent(type, bubbles = false, cancelable = false, data = null, origin = '',
                     lastEventId = '', source = null, ports = undefined) {
      if (!MessageEvent.#is(this)) {
        return notBranded('MessageEvent', 'initMessageEvent', this, arguments);
      }

      requireArguments(arguments.length, 1, 'MessageEvent.initMessageEvent');
      type = `${type}`;
      bubbles = !!bubbles;
      cancelable = !!cancelable;
      origin = toUSVString(origin);
      lastEventId = `${lastEventId}`;
      source = toMessageEventSource(source, 'MessageEvent.initMessageEvent');
      const portList = ports === undefined ? emptyPorts
                                           : frozenArray(toPortSequence(ports, 'MessageEvent.initMessageEvent'));
      const state = eventStateOf(this);

      if (!state.dispatching) {
        initializeEvent(state, type, bubbles, cancelable);
        this.#data = data;
        this.#origin = origin;
        this.#lastEventId = lastEventId;
        this.#source = source;
        this.#ports = portList;
      }
    }
  }

  defineInterface(MessageEvent, 'MessageEvent', undefined);

  // MessageEventSource? in Forge: a MessagePort of this compartment, or null.
  function toMessageEventSource(value, where) {
    if (value === undefined || value === null) {
      return null;
    }

    if (portStateOf(value) === undefined) {
      throw typeError(`${where}: 'source' is not a MessagePort.`);
    }

    return value;
  }

  // sequence<MessagePort>.
  function toPortSequence(value, where) {
    if (!isObject(value)) {
      throw typeError(`${where}: 'ports' is not a sequence.`);
    }

    const method = iteratorMethodOf(value, where);

    if (method === undefined) {
      throw typeError(`${where}: 'ports' is not iterable.`);
    }

    const iterator = ReflectApply(method, value, []);

    if (!isObject(iterator)) {
      throw typeError(`${where}: the iterator is not an object.`);
    }

    const next = iterator.next;
    const items = newList();

    for (;;) {
      const result = ReflectApply(next, iterator, []);

      if (!isObject(result)) {
        throw typeError(`${where}: the iterator result is not an object.`);
      }

      if (result.done) {
        return items;
      }

      const item = result.value;

      if (portStateOf(item) === undefined) {
        throw typeError(`${where}: element ${items.length} of 'ports' is not a MessagePort.`);
      }

      listAppend(items, item);
    }
  }

  // MessagePort -> its record: { port (the object that owns the record
  // now; undefined while it travels in a message), entangled (the other
  // port's record, or null), queue and head (the port message queue: the
  // serialized messages not yet dispatched), enabled (start() was called),
  // detached (closed or transferred), scheduled (a delivery task is
  // queued) }. Transferring a port moves its record to a new object and
  // leaves the old one a detached record of its own.
  const portStates = new WeakMapCtor();

  function portStateOf(value) {
    return WeakMapGet(portStates, value);
  }

  function newPortRecord() {
    return {
      __proto__: null,
      port: undefined,
      entangled: null,
      queue: newList(),
      head: 0,
      enabled: false,
      detached: false,
      scheduled: false,
    };
  }

  function makePort(record) {
    const port = createPlatformObject(MessagePort.prototype, kMessagePortObject);
    WeakMapSet(eventTargets, port, new MapCtor());
    WeakMapSet(portStates, port, record);
    record.port = port;
    return port;
  }

  function disentangle(record) {
    const other = record.entangled;

    if (other !== null) {
      other.entangled = null;
      record.entangled = null;
    }
  }

  internals.newDOMException = (message, name) => new DOMException(message, name);

  internals.canTransferPort = (port) => {
    const record = portStateOf(port);
    return record !== undefined && !record.detached;
  };

  internals.transferPort = (port) => {
    const record = portStateOf(port);
    const left = newPortRecord();
    left.port = port;
    left.detached = true;
    WeakMapSet(portStates, port, left);
    record.port = undefined;
    record.enabled = false;
    listAppend(transferringPorts, record);
    return transferringPorts.length - 1;
  };

  internals.adoptPort = (index) => {
    const port = makePort(adoptingPorts[index]);
    listAppend(adoptedPorts, port);
    return port;
  };

  function enqueueMessage(record, message) {
    listAppend(record.queue, message);
    scheduleDelivery(record);
  }

  // Each message is dispatched by a task of its own. One task is queued
  // at a time per port, so a burst of messages costs one pending task.
  function scheduleDelivery(record) {
    if (record.enabled && !record.scheduled && record.head < record.queue.length) {
      record.scheduled = true;
      queueTask(() => deliverMessage(record));
    }
  }

  function deliverMessage(record) {
    record.scheduled = false;
    const port = record.port;

    if (!record.enabled || port === undefined || record.head >= record.queue.length) {
      return;
    }

    const message = record.queue[record.head];
    record.queue[record.head] = undefined;
    record.head++;

    if (record.head === record.queue.length) {
      record.queue = newList();
      record.head = 0;
    }

    // The next message's task is queued before this one's listeners run.
    scheduleDelivery(record);
    const out = { __proto__: null, ports: undefined };
    let data;
    let type = 'message';

    try {
      data = deserializeMessage(message, 'MessagePort message', out);
    } catch (error) {
      type = 'messageerror';
      data = null;
      out.ports = undefined;
    }

    const event = makeInternalEvent(MessageEvent, type, { __proto__: null });
    setMessageEventFields(event, data, out.ports === undefined ? emptyPorts : frozenArray(out.ports));
    const state = eventStateOf(event);
    state.isTrusted = true;
    dispatch(port, targetListeners(port), event, state);
  }

  // postMessage's second argument: sequence<object> transfer, or
  // StructuredSerializeOptions (WebIDL overload resolution: an object with
  // a Symbol.iterator method is a sequence).
  function transferFromArgument(value, where) {
    if (value === undefined || value === null) {
      return newList();
    }

    if (isObject(value)) {
      const method = iteratorMethodOf(value, where);

      if (method !== undefined) {
        return toObjectSequence(value, method, where);
      }
    }

    return transferFromOptions(value, where);
  }

  class MessagePort {
    constructor() {
      // Only MessageChannel and transfers make ports.
      throw typeError('Illegal constructor.');
    }

    // The HTML "message port post message steps".
    postMessage(message, transfer = undefined) {
      const record = portStateOf(this);

      if (record === undefined) {
        return notBranded('MessagePort', 'postMessage', this, arguments);
      }

      requireArguments(arguments.length, 1, 'MessagePort.postMessage');
      const list = transferFromArgument(transfer, 'MessagePort.postMessage');
      const target = record.entangled;
      let doomed = false;

      for (let i = 0; i < list.length; i++) {
        if (list[i] === this) {
          throw dataCloneError('MessagePort.postMessage: the transfer list contains the port ' +
                               'that sends the message.');
        }

        if (target !== null && list[i] === target.port) {
          doomed = true;
        }
      }

      const serialized = serializeMessage(message, list, 'MessagePort.postMessage');

      // No entangled port, or the message transfers its own target: the
      // message is dropped (after transferring, as HTML says).
      if (target === null || doomed) {
        discardMessage(serialized);
        return;
      }

      enqueueMessage(target, serialized);
    }

    start() {
      const record = portStateOf(this);

      if (record === undefined) {
        return notBranded('MessagePort', 'start', this, arguments);
      }

      record.enabled = true;
      scheduleDelivery(record);
    }

    // Messages already queued are still dispatched; nothing more arrives,
    // and the port can no longer be transferred. No "close" event (HTML
    // removed it).
    close() {
      const record = portStateOf(this);

      if (record === undefined) {
        return notBranded('MessagePort', 'close', this, arguments);
      }

      record.detached = true;
      disentangle(record);
    }

    get onmessage() {
      return portStateOf(this) !== undefined ? getEventHandler(this, 'message')
                                             : notBranded('MessagePort', 'onmessage', this, arguments);
    }

    // Setting onmessage also starts the port, as HTML says.
    set onmessage(value) {
      const record = portStateOf(this);

      if (record === undefined) {
        return notBranded('MessagePort', 'onmessage=', this, arguments);
      }

      setEventHandler(this, 'message', value);
      record.enabled = true;
      scheduleDelivery(record);
    }

    get onmessageerror() {
      return portStateOf(this) !== undefined ? getEventHandler(this, 'messageerror')
                                             : notBranded('MessagePort', 'onmessageerror', this, arguments);
    }

    set onmessageerror(value) {
      if (portStateOf(this) === undefined) {
        return notBranded('MessagePort', 'onmessageerror=', this, arguments);
      }

      setEventHandler(this, 'messageerror', value);
    }
  }

  ObjectSetPrototypeOf(MessagePort, EventTarget);
  ObjectSetPrototypeOf(MessagePort.prototype, EventTarget.prototype);
  defineInterface(MessagePort, 'MessagePort', undefined);

  // MessageChannel -> { port1, port2 }.
  const channelPorts = new WeakMapCtor();

  class MessageChannel {
    constructor() {
      const self = platformObject(new.target, MessageChannel.prototype);
      const record1 = newPortRecord();
      const record2 = newPortRecord();
      record1.entangled = record2;
      record2.entangled = record1;
      WeakMapSet(channelPorts, self, {
        __proto__: null, port1: makePort(record1), port2: makePort(record2),
      });
      return self;
    }

    get port1() {
      const ports = WeakMapGet(channelPorts, this);
      return ports !== undefined ? ports.port1 : notBranded('MessageChannel', 'port1', this, arguments);
    }

    get port2() {
      const ports = WeakMapGet(channelPorts, this);
      return ports !== undefined ? ports.port2 : notBranded('MessageChannel', 'port2', this, arguments);
    }
  }

  defineInterface(MessageChannel, 'MessageChannel', undefined);

  // ------------------------------------------------------------------
  // URL and URLSearchParams (URL Standard), Phase 10.5
  // ------------------------------------------------------------------

  // runtime/Url.cpp parses: urlParse and urlSet return the eleven getter
  // values of a URL as an array, in this order (runtime/Url.h, Getter).
  // A URL object keeps only that array; a setter reparses the href (which
  // always gives the same URL back) and applies the change in C++.
  const kHref = 0;
  const kOrigin = 1;
  const kProtocol = 2;
  const kUsername = 3;
  const kPassword = 4;
  const kHost = 5;
  const kHostname = 6;
  const kPort = 7;
  const kPathname = 8;
  const kSearch = 9;
  const kHash = 10;

  // runtime/Url.h, Setter.
  const kSetHref = 0;
  const kSetProtocol = 1;
  const kSetUsername = 2;
  const kSetPassword = 3;
  const kSetHost = 4;
  const kSetHostname = 5;
  const kSetPort = 6;
  const kSetPathname = 7;
  const kSetSearch = 8;
  const kSetHash = 9;

  // URL -> { __proto__: null, parts (the array above), params (its
  // URLSearchParams) }.
  const urlRecords = new WeakMapCtor();
  // URLSearchParams -> { __proto__: null, list (of { name, value }),
  // url (the URL record it belongs to, or null) }.
  const searchParamsRecords = new WeakMapCtor();

  // A WebIDL attribute setter called with no argument (only possible
  // through the property descriptor) throws.
  function requireSetterArgument(count, where) {
    if (count < 1) {
      throw typeError(`${where}: the setter needs a value.`);
    }
  }

  // The application/x-www-form-urlencoded parser, into a list of pairs.
  function parseForm(input) {
    const strings = formParse(input);
    const list = newList();

    for (let i = 0; i + 1 < strings.length; i += 2) {
      listAppend(list, { __proto__: null, name: strings[i], value: strings[i + 1] });
    }

    return list;
  }

  // The application/x-www-form-urlencoded serializer.
  function serializeForm(list) {
    let output = '';

    for (let i = 0; i < list.length; i++) {
      const pair = list[i];
      output += `${i === 0 ? '' : '&'}${formEncode(pair.name)}=${formEncode(pair.value)}`;
    }

    return output;
  }

  // The query of a URL's parts, as the URLSearchParams list sees it.
  function queryOf(parts) {
    const search = parts[kSearch];
    return search === '' ? '' : StringPrototypeSlice(search, 1);
  }

  function newSearchParams(list, urlRecord) {
    const self = createPlatformObject(URLSearchParams.prototype, kPlatformObject);
    WeakMapSet(searchParamsRecords, self, { __proto__: null, list, url: urlRecord });
    return self;
  }

  // Makes `self` a URL object for the parts urlParse returned.
  function initUrl(self, parts) {
    const record = { __proto__: null, parts, params: undefined };
    WeakMapSet(urlRecords, self, record);
    return self;
  }

  function parseUrlArguments(url, base, argumentCount, where) {
    requireArguments(argumentCount, 1, where);
    const input = toUSVString(url);
    return urlParse(input, base === undefined ? undefined : toUSVString(base));
  }

  class URL {
    constructor(url, base = undefined) {
      const parts = parseUrlArguments(url, base, arguments.length, 'URL constructor');
      const self = platformObject(new.target, URL.prototype);

      if (parts === null) {
        throw typeError('URL constructor: the string is not a valid URL.');
      }

      return initUrl(self, parts);
    }

    static createObjectURL(blob) {
      requireArguments(arguments.length, 1, 'URL.createObjectURL');
      if (WeakMapGet(blobs, blob) === undefined) {
        throw typeError('URL.createObjectURL requires a Blob.');
      }
      let url;
      do {
        url = 'blob:null/' + createUuid(cryptoObject);
      } while (MapGet(blobUrls, url) !== undefined);
      MapSet(blobUrls, url, blob);
      return url;
    }

    static revokeObjectURL(url) {
      requireArguments(arguments.length, 1, 'URL.revokeObjectURL');
      const parts = urlParse(toUSVString(url), undefined);
      if (parts !== null && parts[kProtocol] === 'blob:') {
        MapDelete(blobUrls, parts[kHref]);
      }
    }

    static parse(url, base = undefined) {
      const parts = parseUrlArguments(url, base, arguments.length, 'URL.parse');
      return parts === null ? null : initUrl(createPlatformObject(URL.prototype, kPlatformObject), parts);
    }

    static canParse(url, base = undefined) {
      return parseUrlArguments(url, base, arguments.length, 'URL.canParse') !== null;
    }

    get href() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kHref] : notBranded('URL', 'href', this, arguments);
    }

    set href(value) {
      const record = WeakMapGet(urlRecords, this);

      if (record === undefined) {
        return notBranded('URL', 'href=', this, arguments);
      }

      requireSetterArgument(arguments.length, 'URL.href');
      const parts = urlSet(record.parts[kHref], kSetHref, toUSVString(value));

      if (parts === null) {
        throw typeError('URL.href: the string is not a valid URL.');
      }

      record.parts = parts;
      if (record.params !== undefined) {
        WeakMapGet(searchParamsRecords, record.params).list = parseForm(queryOf(parts));
      }
    }

    get origin() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kOrigin] : notBranded('URL', 'origin', this, arguments);
    }

    get protocol() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kProtocol] : notBranded('URL', 'protocol', this, arguments);
    }

    set protocol(value) {
      setUrlPart(this, kSetProtocol, 'protocol', value, arguments);
    }

    get username() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kUsername] : notBranded('URL', 'username', this, arguments);
    }

    set username(value) {
      setUrlPart(this, kSetUsername, 'username', value, arguments);
    }

    get password() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kPassword] : notBranded('URL', 'password', this, arguments);
    }

    set password(value) {
      setUrlPart(this, kSetPassword, 'password', value, arguments);
    }

    get host() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kHost] : notBranded('URL', 'host', this, arguments);
    }

    set host(value) {
      setUrlPart(this, kSetHost, 'host', value, arguments);
    }

    get hostname() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kHostname] : notBranded('URL', 'hostname', this, arguments);
    }

    set hostname(value) {
      setUrlPart(this, kSetHostname, 'hostname', value, arguments);
    }

    get port() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kPort] : notBranded('URL', 'port', this, arguments);
    }

    set port(value) {
      setUrlPart(this, kSetPort, 'port', value, arguments);
    }

    get pathname() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kPathname] : notBranded('URL', 'pathname', this, arguments);
    }

    set pathname(value) {
      setUrlPart(this, kSetPathname, 'pathname', value, arguments);
    }

    get search() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kSearch] : notBranded('URL', 'search', this, arguments);
    }

    set search(value) {
      const record = WeakMapGet(urlRecords, this);

      if (record === undefined) {
        return notBranded('URL', 'search=', this, arguments);
      }

      requireSetterArgument(arguments.length, 'URL.search');
      const parts = urlSet(record.parts[kHref], kSetSearch, toUSVString(value));
      record.parts = parts;
      // From the query as stored (tabs and newlines removed, percent-
      // encoded), which is what WPT's stripping cases expect.
      if (record.params !== undefined) {
        WeakMapGet(searchParamsRecords, record.params).list = parseForm(queryOf(parts));
      }
    }

    get searchParams() {
      const record = WeakMapGet(urlRecords, this);
      if (record === undefined) {
        return notBranded('URL', 'searchParams', this, arguments);
      }
      // Parse only on first access, then keep the same live object across setters.
      if (record.params === undefined) {
        record.params = newSearchParams(parseForm(queryOf(record.parts)), record);
      }
      return record.params;
    }

    get hash() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kHash] : notBranded('URL', 'hash', this, arguments);
    }

    set hash(value) {
      setUrlPart(this, kSetHash, 'hash', value, arguments);
    }

    toJSON() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kHref] : notBranded('URL', 'toJSON', this, arguments);
    }

    toString() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.parts[kHref] : notBranded('URL', 'toString', this, arguments);
    }
  }

  function setUrlPart(self, setter, member, value, args) {
    const record = WeakMapGet(urlRecords, self);

    if (record === undefined) {
      return notBranded('URL', `${member}=`, self, args);
    }

    requireSetterArgument(args.length, `URL.${member}`);
    record.parts = urlSet(record.parts[kHref], setter, toUSVString(value));
    return undefined;
  }

  defineInterface(URL, 'URL', undefined);

  // The URLSearchParams update steps: the URL's query follows the list.
  function updateUrl(params) {
    if (params.url !== null) {
      params.url.parts = urlSetQuery(params.url.parts[kHref], serializeForm(params.list));
    }
  }

  // WebIDL sequence<USVString>, for one item of a sequence<sequence<...>>.
  function toPair(value, where) {
    if (!isObject(value)) {
      throw typeError(`${where}: an item of the sequence is not a sequence.`);
    }

    const method = value[SymbolIterator];

    if (typeof method !== 'function') {
      throw typeError(`${where}: an item of the sequence is not iterable.`);
    }

    const items = iterateToList(value, method, where);

    if (items.length !== 2) {
      throw typeError(`${where}: each pair needs exactly two items, not ${items.length}.`);
    }

    return { __proto__: null, name: toUSVString(items[0]), value: toUSVString(items[1]) };
  }

  // The items of an iterable, read with the @@iterator method the caller
  // already looked up (WebIDL "create a sequence from an iterable").
  function iterateToList(value, method, where, convert = undefined) {
    const iterator = ReflectApply(method, value, []);

    if (!isObject(iterator)) {
      throw typeError(`${where}: the iterator is not an object.`);
    }

    const next = iterator.next;
    const items = newList();

    for (;;) {
      const result = ReflectApply(next, iterator, []);

      if (!isObject(result)) {
        throw typeError(`${where}: the iterator result is not an object.`);
      }

      if (result.done) {
        return items;
      }

      listAppend(items, convert === undefined ? result.value : convert(result.value));
    }
  }

  // URLSearchParams init: (sequence<sequence<USVString>> or
  // record<USVString, USVString> or USVString), converted as WebIDL
  // converts that union.
  function initToList(init, where) {
    if (!isObject(init)) {
      const string = toUSVString(init);
      return parseForm(string !== '' && string[0] === '?' ? StringPrototypeSlice(string, 1) : string);
    }

    const method = init[SymbolIterator];

    if (method !== undefined && method !== null) {
      if (typeof method !== 'function') {
        throw typeError(`${where}: the value's Symbol.iterator is not a function.`);
      }

      const items = iterateToList(init, method, where);
      const list = newList();

      for (let i = 0; i < items.length; i++) {
        listAppend(list, toPair(items[i], where));
      }

      return list;
    }

    // record<USVString, USVString>: enumerable own keys in order; a later
    // key that converts to the same string replaces the earlier value.
    const keys = ReflectOwnKeys(init);
    const list = newList();
    const positions = new MapCtor();

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const desc = ReflectGetOwnPropertyDescriptor(init, key);

      if (desc === undefined || !desc.enumerable) {
        continue;
      }

      const name = toUSVString(key);
      const value = toUSVString(init[key]);
      const position = MapGet(positions, name);

      if (position !== undefined) {
        list[position].value = value;
      } else {
        MapSet(positions, name, list.length);
        listAppend(list, { __proto__: null, name, value });
      }
    }

    return list;
  }

  // A stable sort by name, in code units (a merge sort over the list).
  function sortPairs(list) {
    const count = list.length;
    let from = list;
    let to = newList();

    for (let width = 1; width < count; width *= 2) {
      for (let start = 0; start < count; start += 2 * width) {
        const middle = MathMin(start + width, count);
        const end = MathMin(start + 2 * width, count);
        let left = start;
        let right = middle;

        for (let k = start; k < end; k++) {
          if (left < middle && (right >= end || !(from[right].name < from[left].name))) {
            to[k] = from[left++];
          } else {
            to[k] = from[right++];
          }
        }
      }

      to.length = count;
      const swap = from;
      from = to;
      to = swap;
    }

    return from;
  }

  class URLSearchParams {
    constructor(init = '') {
      const self = platformObject(new.target, URLSearchParams.prototype);
      WeakMapSet(searchParamsRecords, self, {
        __proto__: null, list: initToList(init, 'URLSearchParams constructor'), url: null,
      });
      return self;
    }

    get size() {
      const params = WeakMapGet(searchParamsRecords, this);
      return params !== undefined ? params.list.length : notBranded('URLSearchParams', 'size', this, arguments);
    }

    append(name, value) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'append', this, arguments);
      }

      requireArguments(arguments.length, 2, 'URLSearchParams.append');
      const pair = { __proto__: null, name: toUSVString(name), value: toUSVString(value) };
      listAppend(params.list, pair);
      updateUrl(params);
      return undefined;
    }

    delete(name, value = undefined) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'delete', this, arguments);
      }

      requireArguments(arguments.length, 1, 'URLSearchParams.delete');
      name = toUSVString(name);
      value = value === undefined ? undefined : toUSVString(value);
      const kept = newList();

      for (let i = 0; i < params.list.length; i++) {
        const pair = params.list[i];

        if (pair.name !== name || (value !== undefined && pair.value !== value)) {
          listAppend(kept, pair);
        }
      }

      params.list = kept;
      updateUrl(params);
      return undefined;
    }

    get(name) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'get', this, arguments);
      }

      requireArguments(arguments.length, 1, 'URLSearchParams.get');
      name = toUSVString(name);

      for (let i = 0; i < params.list.length; i++) {
        if (params.list[i].name === name) {
          return params.list[i].value;
        }
      }

      return null;
    }

    getAll(name) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'getAll', this, arguments);
      }

      requireArguments(arguments.length, 1, 'URLSearchParams.getAll');
      name = toUSVString(name);
      const values = newList();

      for (let i = 0; i < params.list.length; i++) {
        if (params.list[i].name === name) {
          listAppend(values, params.list[i].value);
        }
      }

      return toArray(values);
    }

    has(name, value = undefined) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'has', this, arguments);
      }

      requireArguments(arguments.length, 1, 'URLSearchParams.has');
      name = toUSVString(name);
      value = value === undefined ? undefined : toUSVString(value);

      for (let i = 0; i < params.list.length; i++) {
        const pair = params.list[i];

        if (pair.name === name && (value === undefined || pair.value === value)) {
          return true;
        }
      }

      return false;
    }

    set(name, value) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'set', this, arguments);
      }

      requireArguments(arguments.length, 2, 'URLSearchParams.set');
      name = toUSVString(name);
      value = toUSVString(value);
      const kept = newList();
      let found = false;

      for (let i = 0; i < params.list.length; i++) {
        const pair = params.list[i];

        if (pair.name !== name) {
          listAppend(kept, pair);
        } else if (!found) {
          found = true;
          listAppend(kept, { __proto__: null, name, value });
        }
      }

      if (!found) {
        listAppend(kept, { __proto__: null, name, value });
      }

      params.list = kept;
      updateUrl(params);
      return undefined;
    }

    sort() {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'sort', this, arguments);
      }

      params.list = sortPairs(params.list);
      updateUrl(params);
      return undefined;
    }

    forEach(callback, thisArg = undefined) {
      const params = WeakMapGet(searchParamsRecords, this);

      if (params === undefined) {
        return notBranded('URLSearchParams', 'forEach', this, arguments);
      }

      requireArguments(arguments.length, 1, 'URLSearchParams.forEach');

      if (typeof callback !== 'function') {
        throw typeError('URLSearchParams.forEach: the callback is not a function.');
      }

      // Live: pairs added or removed by the callback are seen.
      for (let i = 0; i < params.list.length; i++) {
        const pair = params.list[i];
        ReflectApply(callback, thisArg, [pair.value, pair.name, this]);
      }

      return undefined;
    }

    entries() {
      return searchParamsIterator(this, kIterateEntries, 'entries', arguments);
    }

    keys() {
      return searchParamsIterator(this, kIterateKeys, 'keys', arguments);
    }

    values() {
      return searchParamsIterator(this, kIterateValues, 'values', arguments);
    }

    toString() {
      const params = WeakMapGet(searchParamsRecords, this);
      return params !== undefined ? serializeForm(params.list)
                                  : notBranded('URLSearchParams', 'toString', this, arguments);
    }
  }

  // An array of a list's items, made without the array iterator or any
  // setter user code can put on Array.prototype.
  function toArray(list) {
    const array = [];

    for (let i = 0; i < list.length; i++) {
      ObjectDefineProperty(array, i, {
        value: list[i], writable: true, enumerable: true, configurable: true,
      });
    }

    return array;
  }

  // The WebIDL default iterator objects of URLSearchParams: live over the
  // list (pairs added during iteration are visited).
  const kIterateEntries = 0;
  const kIterateKeys = 1;
  const kIterateValues = 2;
  const iteratorStates = new WeakMapCtor();

  const URLSearchParamsIteratorPrototype = ObjectCreate(IteratorPrototype);

  ObjectDefineProperty(URLSearchParamsIteratorPrototype, 'next', {
    value: {
      next() {
        const state = WeakMapGet(iteratorStates, this);

        if (state === undefined) {
          throw typeError("'next' called on an object that is not a URLSearchParams iterator.");
        }

        const list = WeakMapGet(searchParamsRecords, state.target).list;

        if (state.index >= list.length) {
          return { value: undefined, done: true };
        }

        const pair = list[state.index];
        state.index++;
        const value = state.kind === kIterateKeys ? pair.name
                    : state.kind === kIterateValues ? pair.value
                    : [pair.name, pair.value];
        return { value, done: false };
      },
    }.next,
    writable: true, enumerable: true, configurable: true,
  });

  ObjectDefineProperty(URLSearchParamsIteratorPrototype, SymbolToStringTag, {
    value: 'URLSearchParams Iterator', writable: false, enumerable: false, configurable: true,
  });

  function searchParamsIterator(self, kind, member, args) {
    if (WeakMapGet(searchParamsRecords, self) === undefined) {
      return notBranded('URLSearchParams', member, self, args);
    }

    const iterator = ObjectCreate(URLSearchParamsIteratorPrototype);
    WeakMapSet(iteratorStates, iterator, { __proto__: null, target: self, kind, index: 0 });
    return iterator;
  }

  const bodyParamsString = uncurryThis(URLSearchParams.prototype.toString);
  const bodyParamsEach = uncurryThis(URLSearchParams.prototype.forEach);
  defineInterface(URLSearchParams, 'URLSearchParams', undefined);

  // @@iterator is the same function as entries (WebIDL), not enumerable.
  ObjectDefineProperty(URLSearchParams.prototype, SymbolIterator, {
    value: URLSearchParams.prototype.entries, writable: true, enumerable: false, configurable: true,
  });

  // ------------------------------------------------------------------
  // URLPattern (URL Pattern Standard), Phase 10.5.2
  // ------------------------------------------------------------------

  // The pattern compiler is here, next to the RegExp objects it produces:
  // the standard's algorithms interleave compiling with running regular
  // expressions (a protocol pattern decides how the pathname compiles by
  // matching the special schemes). Component values are canonicalized by
  // the C++ URL parser (urlCanonicalize, runtime/Url.h's Canonical).
  // Positions are UTF-16 indexes; code points are read with codePointAt.

  const kCanonProtocol = 0;
  const kCanonUsername = 1;
  const kCanonPassword = 2;
  const kCanonHostname = 3;
  const kCanonPort = 4;
  const kCanonPathname = 5;
  const kCanonOpaquePathname = 6;
  const kCanonSearch = 7;
  const kCanonHash = 8;

  const kSpecialSchemes = { __proto__: null, ftp: '21', file: '', http: '80', https: '443', ws: '80', wss: '443' };
  const kSpecialSchemeList = ['ftp', 'file', 'http', 'https', 'ws', 'wss'];
  const kComponentNames = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'];

  const kFullWildcardRegexp = '.*';
  const kIdStart = /^[$_\p{ID_Start}]$/u;
  const kIdContinue = /^[$_\u200C\u200D\p{ID_Continue}]$/u;
  const kAsciiDigit = /^[0-9]$/;

  function codePointString(cp) {
    return StringFromCodePoint(cp);
  }

  function isValidNameCodePoint(cp, first) {
    return RegExpPrototypeExec(first ? kIdStart : kIdContinue, codePointString(cp)) !== null;
  }

  // Canonicalizes through the C++ URL parser; throws a TypeError when the
  // value cannot be that component.
  function canonicalize(kind, value, protocol) {
    const result = urlCanonicalize(kind, value, protocol);

    if (result === null) {
      throw typeError(`URLPattern: ${JSONStringify(value)} is not valid in this component.`);
    }

    return result;
  }

  function canonicalizeIPv6Hostname(value) {
    let result = '';

    for (let i = 0; i < value.length; i++) {
      const c = value[i];

      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') ||
            c === '[' || c === ']' || c === ':')) {
        throw typeError(`URLPattern: ${JSONStringify(value)} is not a valid IPv6 hostname.`);
      }

      result += StringPrototypeToLowerCase(c);
    }

    return result;
  }

  // ---- The tokenizer ----

  const kTokenOpen = 0;
  const kTokenClose = 1;
  const kTokenRegexp = 2;
  const kTokenName = 3;
  const kTokenChar = 4;
  const kTokenEscapedChar = 5;
  const kTokenOtherModifier = 6;
  const kTokenAsterisk = 7;
  const kTokenEnd = 8;
  const kTokenInvalidChar = 9;

  function codePointLength(cp) {
    return cp > 0xFFFF ? 2 : 1;
  }

  function tokenize(input, strict) {
    const tokens = newList();
    const length = input.length;
    let index = 0;

    const addToken = (type, nextPosition, valuePosition, valueLength) => {
      listAppend(tokens, {
        __proto__: null, type, index,
        value: StringPrototypeSlice(input, valuePosition, valuePosition + valueLength),
      });
      index = nextPosition;
    };

    const error = (nextPosition, valuePosition) => {
      if (strict) {
        throw typeError('URLPattern: the pattern is not valid (unbalanced or misplaced characters).');
      }

      const cp = StringPrototypeCodePointAt(input, valuePosition);
      addToken(kTokenInvalidChar, nextPosition, valuePosition, codePointLength(cp));
    };

    while (index < length) {
      const cp = StringPrototypeCodePointAt(input, index);
      const next = index + codePointLength(cp);

      if (cp === 0x2A) {
        addToken(kTokenAsterisk, next, index, 1);
        continue;
      }

      if (cp === 0x2B || cp === 0x3F) {
        addToken(kTokenOtherModifier, next, index, 1);
        continue;
      }

      if (cp === 0x5C) {
        if (next >= length) {
          error(next, index);
          continue;
        }

        const escaped = StringPrototypeCodePointAt(input, next);
        const len = codePointLength(escaped);
        addToken(kTokenEscapedChar, next + len, next, len);
        continue;
      }

      if (cp === 0x7B) {
        addToken(kTokenOpen, next, index, 1);
        continue;
      }

      if (cp === 0x7D) {
        addToken(kTokenClose, next, index, 1);
        continue;
      }

      if (cp === 0x3A) {
        const nameStart = next;
        let namePosition = nameStart;

        while (namePosition < length) {
          const c = StringPrototypeCodePointAt(input, namePosition);

          if (!isValidNameCodePoint(c, namePosition === nameStart)) {
            break;
          }

          namePosition += codePointLength(c);
        }

        if (namePosition <= nameStart) {
          error(nameStart, index);
          continue;
        }

        addToken(kTokenName, namePosition, nameStart, namePosition - nameStart);
        continue;
      }

      if (cp === 0x28) {
        let depth = 1;
        const regexpStart = next;
        let position = regexpStart;
        let failed = false;

        while (position < length) {
          const c = StringPrototypeCodePointAt(input, position);

          if (c > 0x7F) {
            error(regexpStart, index);
            failed = true;
            break;
          }

          if (position === regexpStart && c === 0x3F) {
            error(regexpStart, index);
            failed = true;
            break;
          }

          if (c === 0x5C) {
            if (position === length - 1) {
              error(regexpStart, index);
              failed = true;
              break;
            }

            const escaped = StringPrototypeCodePointAt(input, position + 1);

            if (escaped > 0x7F) {
              error(regexpStart, index);
              failed = true;
              break;
            }

            position += 2;
            continue;
          }

          if (c === 0x29) {
            depth--;

            if (depth === 0) {
              position++;
              break;
            }
          } else if (c === 0x28) {
            depth++;

            if (position === length - 1) {
              error(regexpStart, index);
              failed = true;
              break;
            }

            if (StringPrototypeCodePointAt(input, position + 1) !== 0x3F) {
              error(regexpStart, index);
              failed = true;
              break;
            }
          }

          position++;
        }

        if (failed) {
          continue;
        }

        if (depth !== 0) {
          error(regexpStart, index);
          continue;
        }

        const regexpLength = position - regexpStart - 1;

        if (regexpLength === 0) {
          error(regexpStart, index);
          continue;
        }

        addToken(kTokenRegexp, position, regexpStart, regexpLength);
        continue;
      }

      addToken(kTokenChar, next, index, next - index);
    }

    listAppend(tokens, { __proto__: null, type: kTokenEnd, index, value: '' });
    return tokens;
  }

  // ---- The pattern parser ----

  const kPartFixedText = 0;
  const kPartRegexp = 1;
  const kPartSegmentWildcard = 2;
  const kPartFullWildcard = 3;

  const kModifierNone = 0;
  const kModifierOptional = 1;
  const kModifierZeroOrMore = 2;
  const kModifierOneOrMore = 3;

  function modifierString(modifier) {
    return modifier === kModifierOptional ? '?' : modifier === kModifierZeroOrMore ? '*'
         : modifier === kModifierOneOrMore ? '+' : '';
  }

  function escapeRegexpString(input) {
    let result = '';

    for (let i = 0; i < input.length; i++) {
      const c = input[i];

      if (c === '.' || c === '+' || c === '*' || c === '?' || c === '^' || c === '$' || c === '{' ||
          c === '}' || c === '(' || c === ')' || c === '[' || c === ']' || c === '|' || c === '/' ||
          c === '\\') {
        result += '\\';
      }

      result += c;
    }

    return result;
  }

  function escapePatternString(input) {
    let result = '';

    for (let i = 0; i < input.length; i++) {
      const c = input[i];

      if (c === '+' || c === '*' || c === '?' || c === ':' || c === '{' || c === '}' || c === '(' ||
          c === ')' || c === '\\') {
        result += '\\';
      }

      result += c;
    }

    return result;
  }

  function segmentWildcardRegexp(options) {
    return `[^${escapeRegexpString(options.delimiter)}]+?`;
  }

  function parsePatternString(input, options, encode) {
    const tokens = tokenize(input, true);
    const parts = newList();
    const names = new MapCtor();
    let index = 0;
    let pending = '';
    let nextNumericName = 0;
    const segmentWildcard = segmentWildcardRegexp(options);

    const tryConsume = (type) => {
      const token = tokens[index];

      if (token.type !== type) {
        return null;
      }

      index++;
      return token;
    };

    const tryConsumeModifier = () => {
      const token = tryConsume(kTokenOtherModifier);
      return token !== null ? token : tryConsume(kTokenAsterisk);
    };

    const tryConsumeRegexpOrWildcard = (nameToken) => {
      const token = tryConsume(kTokenRegexp);
      return nameToken === null && token === null ? tryConsume(kTokenAsterisk) : token;
    };

    const consumeRequired = (type) => {
      const token = tryConsume(type);

      if (token === null) {
        throw typeError('URLPattern: the pattern is not valid (a group is not closed).');
      }

      return token;
    };

    const consumeText = () => {
      let result = '';

      for (;;) {
        let token = tryConsume(kTokenChar);

        if (token === null) {
          token = tryConsume(kTokenEscapedChar);
        }

        if (token === null) {
          return result;
        }

        result += token.value;
      }
    };

    const maybeAddPendingFixedValue = () => {
      if (pending === '') {
        return;
      }

      const encoded = encode(pending);
      pending = '';
      listAppend(parts, {
        __proto__: null, type: kPartFixedText, value: encoded, modifier: kModifierNone,
        name: '', prefix: '', suffix: '',
      });
    };

    const addPart = (prefix, nameToken, regexpOrWildcardToken, suffix, modifierToken) => {
      let modifier = kModifierNone;

      if (modifierToken !== null) {
        const v = modifierToken.value;
        modifier = v === '?' ? kModifierOptional : v === '*' ? kModifierZeroOrMore : kModifierOneOrMore;
      }

      if (nameToken === null && regexpOrWildcardToken === null && modifier === kModifierNone) {
        pending += prefix;
        return;
      }

      maybeAddPendingFixedValue();

      if (nameToken === null && regexpOrWildcardToken === null) {
        if (prefix === '') {
          return;
        }

        listAppend(parts, {
          __proto__: null, type: kPartFixedText, value: encode(prefix), modifier,
          name: '', prefix: '', suffix: '',
        });
        return;
      }

      let regexpValue;

      if (regexpOrWildcardToken === null) {
        regexpValue = segmentWildcard;
      } else if (regexpOrWildcardToken.type === kTokenAsterisk) {
        regexpValue = kFullWildcardRegexp;
      } else {
        regexpValue = regexpOrWildcardToken.value;
      }

      let type = kPartRegexp;

      if (regexpValue === segmentWildcard) {
        type = kPartSegmentWildcard;
        regexpValue = '';
      } else if (regexpValue === kFullWildcardRegexp) {
        type = kPartFullWildcard;
        regexpValue = '';
      }

      let name = '';

      if (nameToken !== null) {
        name = nameToken.value;
      } else if (regexpOrWildcardToken !== null) {
        name = `${nextNumericName}`;
        nextNumericName++;
      }

      if (MapGet(names, name) !== undefined) {
        throw typeError(`URLPattern: the group name ${JSONStringify(name)} is used twice.`);
      }

      MapSet(names, name, true);
      listAppend(parts, {
        __proto__: null, type, value: regexpValue, modifier, name,
        prefix: encode(prefix), suffix: encode(suffix),
      });
    };

    while (index < tokens.length) {
      const charToken = tryConsume(kTokenChar);
      let nameToken = tryConsume(kTokenName);
      let regexpOrWildcardToken = tryConsumeRegexpOrWildcard(nameToken);

      if (nameToken !== null || regexpOrWildcardToken !== null) {
        let prefix = charToken !== null ? charToken.value : '';

        if (prefix !== '' && prefix !== options.prefix) {
          pending += prefix;
          prefix = '';
        }

        maybeAddPendingFixedValue();
        const modifierToken = tryConsumeModifier();
        addPart(prefix, nameToken, regexpOrWildcardToken, '', modifierToken);
        continue;
      }

      let fixedToken = charToken;

      if (fixedToken === null) {
        fixedToken = tryConsume(kTokenEscapedChar);
      }

      if (fixedToken !== null) {
        pending += fixedToken.value;
        continue;
      }

      const openToken = tryConsume(kTokenOpen);

      if (openToken !== null) {
        const prefix = consumeText();
        nameToken = tryConsume(kTokenName);
        regexpOrWildcardToken = tryConsumeRegexpOrWildcard(nameToken);
        const suffix = consumeText();
        consumeRequired(kTokenClose);
        const modifierToken = tryConsumeModifier();
        addPart(prefix, nameToken, regexpOrWildcardToken, suffix, modifierToken);
        continue;
      }

      maybeAddPendingFixedValue();
      consumeRequired(kTokenEnd);
    }

    return parts;
  }

  function generateRegexpAndNames(parts, options) {
    let result = '^';
    const names = newList();
    const segmentWildcard = segmentWildcardRegexp(options);

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];

      if (part.type === kPartFixedText) {
        result += part.modifier === kModifierNone ? escapeRegexpString(part.value)
          : `(?:${escapeRegexpString(part.value)})${modifierString(part.modifier)}`;
        continue;
      }

      listAppend(names, part.name);
      const regexpValue = part.type === kPartSegmentWildcard ? segmentWildcard
                        : part.type === kPartFullWildcard ? kFullWildcardRegexp : part.value;
      const modifier = modifierString(part.modifier);

      if (part.prefix === '' && part.suffix === '') {
        result += part.modifier === kModifierNone || part.modifier === kModifierOptional
          ? `(${regexpValue})${modifier}` : `((?:${regexpValue})${modifier})`;
        continue;
      }

      const prefix = escapeRegexpString(part.prefix);
      const suffix = escapeRegexpString(part.suffix);

      if (part.modifier === kModifierNone || part.modifier === kModifierOptional) {
        result += `(?:${prefix}(${regexpValue})${suffix})${modifier}`;
        continue;
      }

      result += `(?:${prefix}((?:${regexpValue})(?:${suffix}${prefix}(?:${regexpValue}))*)${suffix})`;

      if (part.modifier === kModifierZeroOrMore) {
        result += '?';
      }
    }

    return { __proto__: null, regexp: `${result}$`, names };
  }

  function isAsciiDigitString(s) {
    return s !== '' && RegExpPrototypeExec(kAsciiDigit, s[0]) !== null;
  }

  function generatePatternString(parts, options) {
    let result = '';
    const segmentWildcard = segmentWildcardRegexp(options);

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const previous = i > 0 ? parts[i - 1] : null;
      const next = i < parts.length - 1 ? parts[i + 1] : null;

      if (part.type === kPartFixedText) {
        result += part.modifier === kModifierNone ? escapePatternString(part.value)
          : `{${escapePatternString(part.value)}}${modifierString(part.modifier)}`;
        continue;
      }

      const customName = !isAsciiDigitString(part.name);
      let needsGrouping = part.suffix !== '' || (part.prefix !== '' && part.prefix !== options.prefix);

      if (!needsGrouping && customName && part.type === kPartSegmentWildcard &&
          part.modifier === kModifierNone && next !== null && next.prefix === '' && next.suffix === '') {
        if (next.type === kPartFixedText) {
          needsGrouping = next.value !== '' &&
            isValidNameCodePoint(StringPrototypeCodePointAt(next.value, 0), false);
        } else {
          needsGrouping = isAsciiDigitString(next.name);
        }
      }

      if (!needsGrouping && part.prefix === '' && previous !== null && previous.type === kPartFixedText &&
          previous.value !== '' && previous.value[previous.value.length - 1] === options.prefix) {
        needsGrouping = true;
      }

      if (needsGrouping) {
        result += '{';
      }

      result += escapePatternString(part.prefix);

      if (customName) {
        result += `:${part.name}`;
      }

      if (part.type === kPartRegexp) {
        result += `(${part.value})`;
      } else if (part.type === kPartSegmentWildcard && !customName) {
        result += `(${segmentWildcard})`;
      } else if (part.type === kPartFullWildcard) {
        if (!customName && (previous === null || previous.type === kPartFixedText ||
                            previous.modifier !== kModifierNone || needsGrouping || part.prefix !== '')) {
          result += '*';
        } else {
          result += `(${kFullWildcardRegexp})`;
        }
      }

      if (part.type === kPartSegmentWildcard && customName && part.suffix !== '' &&
          isValidNameCodePoint(StringPrototypeCodePointAt(part.suffix, 0), false)) {
        result += '\\';
      }

      result += escapePatternString(part.suffix);

      if (needsGrouping) {
        result += '}';
      }

      result += modifierString(part.modifier);
    }

    return result;
  }

  const kDefaultOptions = { __proto__: null, delimiter: '', prefix: '', ignoreCase: false };
  const kHostnameOptions = { __proto__: null, delimiter: '.', prefix: '', ignoreCase: false };
  const kPathnameOptions = { __proto__: null, delimiter: '/', prefix: '/', ignoreCase: false };

  function withIgnoreCase(options, ignoreCase) {
    return { __proto__: null, delimiter: options.delimiter, prefix: options.prefix, ignoreCase };
  }

  // A compiled component: { patternString, regexp, names, hasRegExpGroups }.
  function compileComponent(input, encode, options) {
    const parts = parsePatternString(input, options, encode);
    const generated = generateRegexpAndNames(parts, options);
    let regexp;

    try {
      regexp = new RegExpCtor(generated.regexp, options.ignoreCase ? 'vi' : 'v');
    } catch {
      throw typeError('URLPattern: a regular expression group of the pattern is not valid.');
    }

    let hasRegExpGroups = false;

    for (let i = 0; i < parts.length; i++) {
      if (parts[i].type === kPartRegexp) {
        hasRegExpGroups = true;
      }
    }

    return {
      __proto__: null, patternString: generatePatternString(parts, options), regexp,
      names: generated.names, hasRegExpGroups,
    };
  }

  function protocolMatchesSpecialScheme(component) {
    for (let i = 0; i < kSpecialSchemeList.length; i++) {
      if (RegExpPrototypeExec(component.regexp, kSpecialSchemeList[i]) !== null) {
        return true;
      }
    }

    return false;
  }

  // ---- The constructor string parser ----

  const kStateInit = 0;
  const kStateProtocol = 1;
  const kStateAuthority = 2;
  const kStateUsername = 3;
  const kStatePassword = 4;
  const kStateHostname = 5;
  const kStatePort = 6;
  const kStatePathname = 7;
  const kStateSearch = 8;
  const kStateHash = 9;
  const kStateDone = 10;
  const kStateKeys = [undefined, 'protocol', undefined, 'username', 'password', 'hostname', 'port',
                      'pathname', 'search', 'hash'];

  function parseConstructorString(input) {
    const tokens = tokenize(input, false);
    const result = { __proto__: null };
    let componentStart = 0;
    let tokenIndex = 0;
    let tokenIncrement = 1;
    let groupDepth = 0;
    let bracketDepth = 0;
    let protocolMatchesSpecial = false;
    let state = kStateInit;

    const safeToken = (i) => (i < tokens.length ? tokens[i] : tokens[tokens.length - 1]);
    const isNonSpecialPatternChar = (i, value) => {
      const token = safeToken(i);
      return token.value === value &&
        (token.type === kTokenChar || token.type === kTokenEscapedChar || token.type === kTokenInvalidChar);
    };
    const isSearchPrefix = () => {
      if (isNonSpecialPatternChar(tokenIndex, '?')) {
        return true;
      }

      if (tokens[tokenIndex].value !== '?') {
        return false;
      }

      if (tokenIndex - 1 < 0) {
        return true;
      }

      const previous = safeToken(tokenIndex - 1);
      return !(previous.type === kTokenName || previous.type === kTokenRegexp ||
               previous.type === kTokenClose || previous.type === kTokenAsterisk);
    };
    const makeComponentString = () => {
      const token = tokens[tokenIndex];
      const start = safeToken(componentStart).index;
      return StringPrototypeSlice(input, start, token.index);
    };
    const rewind = () => {
      tokenIndex = componentStart;
      tokenIncrement = 0;
    };
    const has = (key) => result[key] !== undefined;
    const changeState = (newState, skip) => {
      if (state !== kStateInit && state !== kStateAuthority && state !== kStateDone) {
        result[kStateKeys[state]] = makeComponentString();
      }

      if (state !== kStateInit && newState !== kStateDone) {
        if ((state === kStateProtocol || state === kStateAuthority || state === kStateUsername ||
             state === kStatePassword) &&
            (newState === kStatePort || newState === kStatePathname || newState === kStateSearch ||
             newState === kStateHash) && !has('hostname')) {
          result.hostname = '';
        }

        if ((state === kStateProtocol || state === kStateAuthority || state === kStateUsername ||
             state === kStatePassword || state === kStateHostname || state === kStatePort) &&
            (newState === kStateSearch || newState === kStateHash) && !has('pathname')) {
          result.pathname = protocolMatchesSpecial ? '/' : '';
        }

        if ((state === kStateProtocol || state === kStateAuthority || state === kStateUsername ||
             state === kStatePassword || state === kStateHostname || state === kStatePort ||
             state === kStatePathname) && newState === kStateHash && !has('search')) {
          result.search = '';
        }
      }

      state = newState;
      tokenIndex += skip;
      componentStart = tokenIndex;
      tokenIncrement = 0;
    };

    while (tokenIndex < tokens.length) {
      tokenIncrement = 1;
      const token = tokens[tokenIndex];

      if (token.type === kTokenEnd) {
        if (state === kStateInit) {
          rewind();

          if (isNonSpecialPatternChar(tokenIndex, '#')) {
            changeState(kStateHash, 1);
          } else if (isSearchPrefix()) {
            changeState(kStateSearch, 1);
          } else {
            changeState(kStatePathname, 0);
          }

          tokenIndex += tokenIncrement;
          continue;
        }

        if (state === kStateAuthority) {
          rewind();
          state = kStateHostname;
          tokenIndex += tokenIncrement;
          continue;
        }

        changeState(kStateDone, 0);
        break;
      }

      if (token.type === kTokenOpen) {
        groupDepth++;
        tokenIndex += tokenIncrement;
        continue;
      }

      if (groupDepth > 0) {
        if (token.type === kTokenClose) {
          groupDepth--;
        } else {
          tokenIndex += tokenIncrement;
          continue;
        }
      }

      switch (state) {
        case kStateInit:
          if (isNonSpecialPatternChar(tokenIndex, ':')) {
            rewind();
            state = kStateProtocol;
          }
          break;

        case kStateProtocol:
          if (isNonSpecialPatternChar(tokenIndex, ':')) {
            const protocolComponent = compileComponent(makeComponentString(),
              (v) => canonicalize(kCanonProtocol, v), kDefaultOptions);
            protocolMatchesSpecial = protocolMatchesSpecialScheme(protocolComponent);
            let nextState = kStatePathname;
            let skip = 1;

            if (isNonSpecialPatternChar(tokenIndex + 1, '/') && isNonSpecialPatternChar(tokenIndex + 2, '/')) {
              nextState = kStateAuthority;
              skip = 3;
            } else if (protocolMatchesSpecial) {
              nextState = kStateAuthority;
            }

            changeState(nextState, skip);
          }
          break;

        case kStateAuthority:
          if (isNonSpecialPatternChar(tokenIndex, '@')) {
            rewind();
            state = kStateUsername;
          } else if (isNonSpecialPatternChar(tokenIndex, '/') || isSearchPrefix() ||
                     isNonSpecialPatternChar(tokenIndex, '#')) {
            rewind();
            state = kStateHostname;
          }
          break;

        case kStateUsername:
          if (isNonSpecialPatternChar(tokenIndex, ':')) {
            changeState(kStatePassword, 1);
          } else if (isNonSpecialPatternChar(tokenIndex, '@')) {
            changeState(kStateHostname, 1);
          }
          break;

        case kStatePassword:
          if (isNonSpecialPatternChar(tokenIndex, '@')) {
            changeState(kStateHostname, 1);
          }
          break;

        case kStateHostname:
          if (isNonSpecialPatternChar(tokenIndex, '[')) {
            bracketDepth++;
          } else if (isNonSpecialPatternChar(tokenIndex, ']')) {
            bracketDepth--;
          } else if (isNonSpecialPatternChar(tokenIndex, ':') && bracketDepth === 0) {
            changeState(kStatePort, 1);
          } else if (isNonSpecialPatternChar(tokenIndex, '/')) {
            changeState(kStatePathname, 0);
          } else if (isSearchPrefix()) {
            changeState(kStateSearch, 1);
          } else if (isNonSpecialPatternChar(tokenIndex, '#')) {
            changeState(kStateHash, 1);
          }
          break;

        case kStatePort:
          if (isNonSpecialPatternChar(tokenIndex, '/')) {
            changeState(kStatePathname, 0);
          } else if (isSearchPrefix()) {
            changeState(kStateSearch, 1);
          } else if (isNonSpecialPatternChar(tokenIndex, '#')) {
            changeState(kStateHash, 1);
          }
          break;

        case kStatePathname:
          if (isSearchPrefix()) {
            changeState(kStateSearch, 1);
          } else if (isNonSpecialPatternChar(tokenIndex, '#')) {
            changeState(kStateHash, 1);
          }
          break;

        case kStateSearch:
          if (isNonSpecialPatternChar(tokenIndex, '#')) {
            changeState(kStateHash, 1);
          }
          break;

        default:
          break;
      }

      tokenIndex += tokenIncrement;
    }

    if (has('hostname') && !has('port')) {
      result.port = '';
    }

    return result;
  }

  // ---- URLPatternInit processing ----

  // WebIDL URLPatternInit: USVString members, read in lexicographic order.
  // Returns a null-prototype record of the members present.
  const kInitMembers = ['baseURL', 'hash', 'hostname', 'password', 'pathname', 'port', 'protocol',
                        'search', 'username'];

  function toURLPatternInit(value, where) {
    const dictionary = toDictionary(value, where);
    const init = { __proto__: null };

    if (dictionary === undefined) {
      return init;
    }

    for (let i = 0; i < kInitMembers.length; i++) {
      const member = dictionary[kInitMembers[i]];

      if (member !== undefined) {
        init[kInitMembers[i]] = toUSVString(member);
      }
    }

    return init;
  }

  function isAbsolutePathname(input, type) {
    if (input === '') {
      return false;
    }

    if (input[0] === '/') {
      return true;
    }

    if (type === 'url' || input.length < 2) {
      return false;
    }

    return (input[0] === '\\' || input[0] === '{') && input[1] === '/';
  }

  function processBaseUrlString(input, type) {
    return type === 'pattern' ? escapePatternString(input) : input;
  }

  // `base` is a full set of initial values (all null for patterns, all ""
  // for matching).
  function processInit(init, type, base) {
    const result = { __proto__: null };

    for (let i = 0; i < kComponentNames.length; i++) {
      if (base[kComponentNames[i]] !== null) {
        result[kComponentNames[i]] = base[kComponentNames[i]];
      }
    }

    let baseUrl = null;
    const has = (key) => init[key] !== undefined;

    if (has('baseURL')) {
      baseUrl = urlParse(init.baseURL, undefined);

      if (baseUrl === null) {
        throw typeError('URLPattern: baseURL is not a valid URL.');
      }

      const scheme = StringPrototypeSlice(baseUrl[kProtocol], 0, baseUrl[kProtocol].length - 1);

      if (!has('protocol')) {
        result.protocol = processBaseUrlString(scheme, type);
      }

      if (type !== 'pattern' && !has('protocol') && !has('hostname') && !has('port') && !has('username')) {
        result.username = processBaseUrlString(baseUrl[kUsername], type);
      }

      if (type !== 'pattern' && !has('protocol') && !has('hostname') && !has('port') && !has('username') &&
          !has('password')) {
        result.password = processBaseUrlString(baseUrl[kPassword], type);
      }

      if (!has('protocol') && !has('hostname')) {
        result.hostname = processBaseUrlString(baseUrl[kHostname], type);
      }

      if (!has('protocol') && !has('hostname') && !has('port')) {
        result.port = baseUrl[kPort];
      }

      if (!has('protocol') && !has('hostname') && !has('port') && !has('pathname')) {
        result.pathname = processBaseUrlString(baseUrl[kPathname], type);
      }

      if (!has('protocol') && !has('hostname') && !has('port') && !has('pathname') && !has('search')) {
        result.search = processBaseUrlString(StringPrototypeSlice(baseUrl[kSearch], 1), type);
      }

      if (!has('protocol') && !has('hostname') && !has('port') && !has('pathname') && !has('search') &&
          !has('hash')) {
        result.hash = processBaseUrlString(StringPrototypeSlice(baseUrl[kHash], 1), type);
      }
    }

    if (has('protocol')) {
      let value = init.protocol;

      if (value !== '' && value[value.length - 1] === ':') {
        value = StringPrototypeSlice(value, 0, value.length - 1);
      }

      result.protocol = type === 'pattern' ? value : canonicalize(kCanonProtocol, value);
    }

    if (has('username')) {
      result.username = type === 'pattern' ? init.username : canonicalize(kCanonUsername, init.username);
    }

    if (has('password')) {
      result.password = type === 'pattern' ? init.password : canonicalize(kCanonPassword, init.password);
    }

    if (has('hostname')) {
      result.hostname = type === 'pattern' ? init.hostname : canonicalize(kCanonHostname, init.hostname);
    }

    if (has('port')) {
      result.port = type === 'pattern' ? init.port
        : canonicalize(kCanonPort, init.port, result.protocol === undefined ? undefined : result.protocol);
    }

    if (has('pathname')) {
      let pathname = init.pathname;

      if (baseUrl !== null && !baseUrlHasOpaquePath(baseUrl) && !isAbsolutePathname(pathname, type)) {
        const basePath = processBaseUrlString(baseUrl[kPathname], type);
        const slash = StringPrototypeLastIndexOf(basePath, '/');

        if (slash !== -1) {
          pathname = StringPrototypeSlice(basePath, 0, slash + 1) + pathname;
        }
      }

      if (type !== 'pattern') {
        const protocol = result.protocol === undefined ? '' : result.protocol;
        pathname = protocol === '' || kSpecialSchemes[protocol] !== undefined
          ? canonicalize(kCanonPathname, pathname) : canonicalize(kCanonOpaquePathname, pathname);
      }

      result.pathname = pathname;
    }

    if (has('search')) {
      let value = init.search;

      if (value !== '' && value[0] === '?') {
        value = StringPrototypeSlice(value, 1);
      }

      result.search = type === 'pattern' ? value : canonicalize(kCanonSearch, value);
    }

    if (has('hash')) {
      let value = init.hash;

      if (value !== '' && value[0] === '#') {
        value = StringPrototypeSlice(value, 1);
      }

      result.hash = type === 'pattern' ? value : canonicalize(kCanonHash, value);
    }

    return result;
  }

  // A URL has an opaque path when it has no host and its path does not
  // start with "/" (the serialization of a path list always does).
  function baseUrlHasOpaquePath(parts) {
    return !StringPrototypeStartsWith(parts[kHref], `${parts[kProtocol]}//`) &&
      !StringPrototypeStartsWith(parts[kPathname], '/');
  }

  const kNullBase = {
    __proto__: null, protocol: null, username: null, password: null, hostname: null, port: null,
    pathname: null, search: null, hash: null,
  };
  const kEmptyBase = {
    __proto__: null, protocol: '', username: '', password: '', hostname: '', port: '', pathname: '',
    search: '', hash: '',
  };

  function isIPv6HostnamePattern(input) {
    if (input.length < 2) {
      return false;
    }

    return input[0] === '[' || ((input[0] === '{' || input[0] === '\\') && input[1] === '[');
  }

  // URLPattern -> { __proto__: null, protocol, username, ... (compiled
  // components) }.
  const urlPatterns = new WeakMapCtor();

  function createUrlPattern(input, baseURL, ignoreCase) {
    let init;

    if (typeof input === 'string') {
      init = parseConstructorString(input);

      if (baseURL === undefined && init.protocol === undefined) {
        throw typeError('URLPattern: a relative pattern string needs a base URL.');
      }

      if (baseURL !== undefined) {
        init.baseURL = baseURL;
      }
    } else {
      if (baseURL !== undefined) {
        throw typeError('URLPattern: a base URL can only be given with a pattern string.');
      }

      init = input;
    }

    const processed = processInit(init, 'pattern', kNullBase);

    for (let i = 0; i < kComponentNames.length; i++) {
      if (processed[kComponentNames[i]] === undefined) {
        processed[kComponentNames[i]] = '*';
      }
    }

    if (kSpecialSchemes[processed.protocol] !== undefined &&
        kSpecialSchemes[processed.protocol] === processed.port) {
      processed.port = '';
    }

    const components = { __proto__: null };
    components.protocol = compileComponent(processed.protocol, (v) => canonicalize(kCanonProtocol, v),
                                           kDefaultOptions);
    components.username = compileComponent(processed.username, (v) => canonicalize(kCanonUsername, v),
                                           kDefaultOptions);
    components.password = compileComponent(processed.password, (v) => canonicalize(kCanonPassword, v),
                                           kDefaultOptions);
    components.hostname = isIPv6HostnamePattern(processed.hostname)
      ? compileComponent(processed.hostname, canonicalizeIPv6Hostname, kHostnameOptions)
      : compileComponent(processed.hostname, (v) => canonicalize(kCanonHostname, v), kHostnameOptions);
    components.port = compileComponent(processed.port, (v) => canonicalize(kCanonPort, v, undefined),
                                       kDefaultOptions);
    const compileOptions = withIgnoreCase(kDefaultOptions, ignoreCase);
    components.pathname = protocolMatchesSpecialScheme(components.protocol)
      ? compileComponent(processed.pathname, (v) => canonicalize(kCanonPathname, v),
                         withIgnoreCase(kPathnameOptions, ignoreCase))
      : compileComponent(processed.pathname, (v) => canonicalize(kCanonOpaquePathname, v), compileOptions);
    components.search = compileComponent(processed.search, (v) => canonicalize(kCanonSearch, v),
                                         compileOptions);
    components.hash = compileComponent(processed.hash, (v) => canonicalize(kCanonHash, v), compileOptions);
    return components;
  }

  // WebIDL URLPatternInput: (USVString or URLPatternInit).
  function toURLPatternInput(value, where) {
    return value === undefined || value === null || isObject(value)
      ? toURLPatternInit(value, where) : toUSVString(value);
  }

  // URLPatternOptions: { boolean ignoreCase = false }.
  function toURLPatternOptions(value, where) {
    const dictionary = toDictionary(value, where);
    return dictionary === undefined ? false : !!dictionary.ignoreCase;
  }

  // A plain object of a record or dictionary (properties defined, never
  // set, so no setter on Object.prototype runs).
  function defineData(object, key, value) {
    ObjectDefineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
  }

  // The match steps: null, or the per-component match arrays and inputs.
  function matchUrlPattern(components, input, baseURL) {
    const inputs = newList();
    listAppend(inputs, input);
    let values;

    if (typeof input !== 'string') {
      if (baseURL !== undefined) {
        throw typeError('URLPattern: a base URL can only be given with a URL string.');
      }

      try {
        values = processInit(input, 'url', kEmptyBase);
      } catch {
        return null;
      }
    } else {
      const parts = urlParse(input, baseURL);

      if (baseURL !== undefined) {
        listAppend(inputs, baseURL);
      }

      if (parts === null) {
        return null;
      }

      values = {
        __proto__: null,
        protocol: StringPrototypeSlice(parts[kProtocol], 0, parts[kProtocol].length - 1),
        username: parts[kUsername], password: parts[kPassword], hostname: parts[kHostname],
        port: parts[kPort], pathname: parts[kPathname],
        search: StringPrototypeSlice(parts[kSearch], 1), hash: StringPrototypeSlice(parts[kHash], 1),
      };
    }

    const matches = { __proto__: null };

    for (let i = 0; i < kComponentNames.length; i++) {
      const name = kComponentNames[i];
      const value = values[name] === undefined ? '' : values[name];
      const match = RegExpPrototypeExec(components[name].regexp, value);

      if (match === null) {
        return null;
      }

      matches[name] = { __proto__: null, input: value, match };
    }

    return { __proto__: null, inputs, matches };
  }

  // The URLPatternInit dictionary of an input, as exec() returns it.
  function initToObject(init) {
    const object = {};

    for (let i = 0; i < kInitMembers.length; i++) {
      if (init[kInitMembers[i]] !== undefined) {
        defineData(object, kInitMembers[i], init[kInitMembers[i]]);
      }
    }

    return object;
  }

  const kResultMembers = ['hash', 'hostname', 'password', 'pathname', 'port', 'protocol', 'search', 'username'];

  class URLPattern {
    constructor(input = undefined, baseURL = undefined, options = undefined) {
      // The overloads: (input, baseURL, options) when the second argument
      // is not a dictionary (undefined, null or an object), else
      // (input, options).
      let base;
      let opts;

      if (arguments.length >= 2 && baseURL !== undefined && baseURL !== null && !isObject(baseURL)) {
        base = baseURL;
        opts = options;
      } else {
        opts = baseURL;
      }

      const convertedInput = toURLPatternInput(input, 'URLPattern constructor');
      const convertedBase = base === undefined ? undefined : toUSVString(base);
      const ignoreCase = toURLPatternOptions(opts, 'URLPattern constructor');
      const self = platformObject(new.target, URLPattern.prototype);
      WeakMapSet(urlPatterns, self, createUrlPattern(convertedInput, convertedBase, ignoreCase));
      return self;
    }

    test(input = undefined, baseURL = undefined) {
      const components = WeakMapGet(urlPatterns, this);

      if (components === undefined) {
        return notBranded('URLPattern', 'test', this, arguments);
      }

      const converted = toURLPatternInput(input, 'URLPattern.test');
      const base = baseURL === undefined ? undefined : toUSVString(baseURL);
      return matchUrlPattern(components, converted, base) !== null;
    }

    exec(input = undefined, baseURL = undefined) {
      const components = WeakMapGet(urlPatterns, this);

      if (components === undefined) {
        return notBranded('URLPattern', 'exec', this, arguments);
      }

      const converted = toURLPatternInput(input, 'URLPattern.exec');
      const base = baseURL === undefined ? undefined : toUSVString(baseURL);
      const matched = matchUrlPattern(components, converted, base);

      if (matched === null) {
        return null;
      }

      const inputs = newList();

      for (let i = 0; i < matched.inputs.length; i++) {
        const item = matched.inputs[i];
        listAppend(inputs, typeof item === 'string' ? item : initToObject(item));
      }

      const result = {};

      for (let i = 0; i < kResultMembers.length; i++) {
        const name = kResultMembers[i];

        if (name === 'password') {
          defineData(result, 'inputs', toArray(inputs));
        }

        const component = components[name];
        const { input: value, match } = matched.matches[name];
        const groups = {};

        for (let g = 0; g < component.names.length; g++) {
          defineData(groups, component.names[g], match[g + 1]);
        }

        const componentResult = {};
        defineData(componentResult, 'groups', groups);
        defineData(componentResult, 'input', value);
        defineData(result, name, componentResult);
      }

      return result;
    }

    get protocol() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.protocol.patternString : notBranded('URLPattern', 'protocol', this, arguments);
    }

    get username() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.username.patternString : notBranded('URLPattern', 'username', this, arguments);
    }

    get password() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.password.patternString : notBranded('URLPattern', 'password', this, arguments);
    }

    get hostname() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.hostname.patternString : notBranded('URLPattern', 'hostname', this, arguments);
    }

    get port() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.port.patternString : notBranded('URLPattern', 'port', this, arguments);
    }

    get pathname() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.pathname.patternString : notBranded('URLPattern', 'pathname', this, arguments);
    }

    get search() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.search.patternString : notBranded('URLPattern', 'search', this, arguments);
    }

    get hash() {
      const c = WeakMapGet(urlPatterns, this);
      return c !== undefined ? c.hash.patternString : notBranded('URLPattern', 'hash', this, arguments);
    }

    get hasRegExpGroups() {
      const c = WeakMapGet(urlPatterns, this);

      if (c === undefined) {
        return notBranded('URLPattern', 'hasRegExpGroups', this, arguments);
      }

      for (let i = 0; i < kComponentNames.length; i++) {
        if (c[kComponentNames[i]].hasRegExpGroups) {
          return true;
        }
      }

      return false;
    }
  }

  defineInterface(URLPattern, 'URLPattern', undefined);

  // ------------------------------------------------------------------
  // performance (High Resolution Time, Performance Timeline, User
  // Timing), Phase 10.6
  // ------------------------------------------------------------------

  // PerformanceEntry -> { __proto__: null, name, entryType, startTime,
  // duration, detail }.
  const entryRecords = new WeakMapCtor();

  function makeEntry(proto, name, entryType, startTime, duration, detail) {
    const entry = createPlatformObject(proto, kPlatformObject);
    WeakMapSet(entryRecords, entry, {
      __proto__: null, name, entryType, startTime, duration, detail,
    });
    return entry;
  }

  // The read-only attributes of PerformanceTiming (Navigation Timing). Only
  // a Window can convert them to timestamps; Forge's global is not one.
  const kTimingAttributes = {
    __proto__: null, navigationStart: true, unloadEventStart: true, unloadEventEnd: true,
    redirectStart: true, redirectEnd: true, fetchStart: true, domainLookupStart: true,
    domainLookupEnd: true, connectStart: true, connectEnd: true, secureConnectionStart: true,
    requestStart: true, responseStart: true, responseEnd: true, domLoading: true,
    domInteractive: true, domContentLoadedEventStart: true, domContentLoadedEventEnd: true,
    domComplete: true, loadEventStart: true, loadEventEnd: true,
  };

  class PerformanceEntry {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get name() {
      const r = WeakMapGet(entryRecords, this);
      return r !== undefined ? r.name : notBranded('PerformanceEntry', 'name', this, arguments);
    }

    get entryType() {
      const r = WeakMapGet(entryRecords, this);
      return r !== undefined ? r.entryType : notBranded('PerformanceEntry', 'entryType', this, arguments);
    }

    get startTime() {
      const r = WeakMapGet(entryRecords, this);
      return r !== undefined ? r.startTime : notBranded('PerformanceEntry', 'startTime', this, arguments);
    }

    get duration() {
      const r = WeakMapGet(entryRecords, this);
      return r !== undefined ? r.duration : notBranded('PerformanceEntry', 'duration', this, arguments);
    }

    toJSON() {
      const r = WeakMapGet(entryRecords, this);

      if (r === undefined) {
        return notBranded('PerformanceEntry', 'toJSON', this, arguments);
      }

      const json = {};
      defineData(json, 'name', r.name);
      defineData(json, 'entryType', r.entryType);
      defineData(json, 'startTime', r.startTime);
      defineData(json, 'duration', r.duration);
      return json;
    }
  }

  defineInterface(PerformanceEntry, 'PerformanceEntry', undefined);

  // `detail`: a structured clone of the value given (null if none).
  function cloneDetail(value, where) {
    if (value === undefined || value === null) {
      return null;
    }

    const message = serializeMessage(value, newList(), where);
    return deserializeMessage(message, where, { __proto__: null, ports: undefined });
  }

  // WebIDL DOMHighResTimeStamp (a double).
  function toTimeStamp(value, where) {
    return toDouble(value, where);
  }

  // PerformanceMarkOptions: { any detail; DOMHighResTimeStamp startTime }.
  // Creates the mark (User Timing, "PerformanceMark constructor" steps).
  function createMark(proto, markName, markOptions, where) {
    const name = `${markName}`;
    const dictionary = toDictionary(markOptions, where);
    const detailValue = dictionary === undefined ? undefined : dictionary.detail;
    const startValue = dictionary === undefined ? undefined : dictionary.startTime;
    let startTime;

    if (startValue !== undefined) {
      startTime = toTimeStamp(startValue, `${where}: 'startTime'`);

      if (startTime < 0) {
        throw typeError(`${where}: 'startTime' cannot be negative.`);
      }
    } else {
      startTime = now();
    }

    return makeEntry(proto, name, 'mark', startTime, 0, cloneDetail(detailValue, where));
  }

  class PerformanceMark {
    constructor(markName, markOptions = undefined) {
      requireArguments(arguments.length, 1, 'PerformanceMark constructor');
      const proto = isObject(new.target.prototype) ? new.target.prototype : PerformanceMark.prototype;
      return createMark(proto, markName, markOptions, 'PerformanceMark constructor');
    }

    get detail() {
      const r = WeakMapGet(entryRecords, this);
      return r !== undefined && r.entryType === 'mark' ? r.detail
        : notBranded('PerformanceMark', 'detail', this, arguments);
    }
  }

  ObjectSetPrototypeOf(PerformanceMark, PerformanceEntry);
  ObjectSetPrototypeOf(PerformanceMark.prototype, PerformanceEntry.prototype);
  defineInterface(PerformanceMark, 'PerformanceMark', undefined);

  class PerformanceMeasure {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get detail() {
      const r = WeakMapGet(entryRecords, this);
      return r !== undefined && r.entryType === 'measure' ? r.detail
        : notBranded('PerformanceMeasure', 'detail', this, arguments);
    }
  }

  ObjectSetPrototypeOf(PerformanceMeasure, PerformanceEntry);
  ObjectSetPrototypeOf(PerformanceMeasure.prototype, PerformanceEntry.prototype);
  defineInterface(PerformanceMeasure, 'PerformanceMeasure', undefined);

  // The performance entry buffer of this realm's user timing entries, in the
  // order they were added.
  let userTimingBuffer = newList();

  // A stable sort by startTime (a merge sort over the list).
  function sortByStartTime(list) {
    const count = list.length;
    let from = listCopy(list, undefined);
    let to = newList();

    for (let width = 1; width < count; width *= 2) {
      for (let start = 0; start < count; start += 2 * width) {
        const middle = MathMin(start + width, count);
        const end = MathMin(start + 2 * width, count);
        let left = start;
        let right = middle;

        for (let k = start; k < end; k++) {
          if (left < middle && (right >= end ||
              WeakMapGet(entryRecords, from[left]).startTime <= WeakMapGet(entryRecords, from[right]).startTime)) {
            to[k] = from[left++];
          } else {
            to[k] = from[right++];
          }
        }
      }

      to.length = count;
      const swap = from;
      from = to;
      to = swap;
    }

    return from;
  }

  // The "filter buffer by name and type" steps, then chronological order.
  function filterEntries(buffer, name, type) {
    const result = newList();

    for (let i = 0; i < buffer.length; i++) {
      const r = WeakMapGet(entryRecords, buffer[i]);

      if ((name === undefined || r.name === name) && (type === undefined || r.entryType === type)) {
        listAppend(result, buffer[i]);
      }
    }

    return toArray(sortByStartTime(result));
  }

  // The "convert a mark to a timestamp" steps.
  function markToTimestamp(mark, where) {
    if (typeof mark === 'string') {
      if (kTimingAttributes[mark] === true) {
        // "Convert a name to a timestamp": the global object is not a Window.
        throw typeError(`${where}: '${mark}' is a Navigation Timing name, which only a window has.`);
      }

      for (let i = userTimingBuffer.length - 1; i >= 0; i--) {
        const r = WeakMapGet(entryRecords, userTimingBuffer[i]);

        if (r.entryType === 'mark' && r.name === mark) {
          return r.startTime;
        }
      }

      throw new DOMException(`${where}: there is no mark named '${mark}'.`, 'SyntaxError');
    }

    if (mark < 0) {
      throw typeError(`${where}: a timestamp cannot be negative.`);
    }

    return mark;
  }

  // (DOMString or DOMHighResTimeStamp): a number stays a number, anything
  // else becomes a string.
  function toMarkOrTime(value, where) {
    return typeof value === 'number' ? toTimeStamp(value, where) : `${value}`;
  }

  // ---- PerformanceObserver ----

  // The registered performance observers of this realm, each
  // { __proto__: null, observer, options (a list) }.
  const registeredObservers = newList();
  // PerformanceObserver -> { __proto__: null, callback, buffer, type
  // ('undefined', 'single' or 'multiple'), requiresDroppedEntries }.
  const observerStates = new WeakMapCtor();
  let observerTaskQueued = false;
  const kSupportedEntryTypes = ObjectFreeze(['mark', 'measure']);

  function isSupportedEntryType(type) {
    return type === 'mark' || type === 'measure';
  }

  function registrationOf(observer) {
    for (let i = 0; i < registeredObservers.length; i++) {
      if (registeredObservers[i].observer === observer) {
        return registeredObservers[i];
      }
    }

    return undefined;
  }

  function queueObserverTask() {
    if (observerTaskQueued) {
      return;
    }

    observerTaskQueued = true;
    queueTask(() => {
      observerTaskQueued = false;
      const observers = listCopy(registeredObservers, undefined);

      for (let i = 0; i < observers.length; i++) {
        const observer = observers[i].observer;
        const state = WeakMapGet(observerStates, observer);
        const entries = state.buffer;

        if (entries.length === 0) {
          continue;
        }

        state.buffer = newList();
        const list = createPlatformObject(PerformanceObserverEntryList.prototype, kPlatformObject);
        WeakMapSet(observerEntryLists, list, entries);
        const options = {};

        if (state.requiresDroppedEntries) {
          defineData(options, 'droppedEntriesCount', 0);
          state.requiresDroppedEntries = false;
        }

        try {
          ReflectApply(state.callback, observer, [list, observer, options]);
        } catch (error) {
          reportException(error, 0);
        }
      }
    });
  }

  // The "queue a PerformanceEntry" steps.
  function queueEntry(entry) {
    const type = WeakMapGet(entryRecords, entry).entryType;
    let interested = false;

    for (let i = 0; i < registeredObservers.length; i++) {
      const registration = registeredObservers[i];
      let matches = false;

      for (let j = 0; j < registration.options.length; j++) {
        const options = registration.options[j];

        if (options.type === type || (options.entryTypes !== undefined && listIncludes(options.entryTypes, type))) {
          matches = true;
        }
      }

      if (matches) {
        listAppend(WeakMapGet(observerStates, registration.observer).buffer, entry);
        interested = true;
      }
    }

    if (interested) {
      queueObserverTask();
    }
  }

  function listIncludes(list, value) {
    for (let i = 0; i < list.length; i++) {
      if (list[i] === value) {
        return true;
      }
    }

    return false;
  }

  // WebIDL sequence<DOMString>.
  function toStringSequence(value, where) {
    if (!isObject(value)) {
      throw typeError(`${where} is not a sequence.`);
    }

    const method = value[SymbolIterator];

    if (typeof method !== 'function') {
      throw typeError(`${where} is not iterable.`);
    }

    const items = iterateToList(value, method, where);
    const result = newList();

    for (let i = 0; i < items.length; i++) {
      listAppend(result, `${items[i]}`);
    }

    return result;
  }

  class PerformanceObserver {
    constructor(callback) {
      requireArguments(arguments.length, 1, 'PerformanceObserver constructor');

      if (typeof callback !== 'function') {
        throw typeError('PerformanceObserver constructor: the callback is not a function.');
      }

      const self = platformObject(new.target, PerformanceObserver.prototype);
      WeakMapSet(observerStates, self, {
        __proto__: null, callback, buffer: newList(), type: 'undefined', requiresDroppedEntries: false,
      });
      return self;
    }

    observe(options = undefined) {
      const state = WeakMapGet(observerStates, this);

      if (state === undefined) {
        return notBranded('PerformanceObserver', 'observe', this, arguments);
      }

      // PerformanceObserverInit, members in lexicographic order.
      const dictionary = toDictionary(options, 'PerformanceObserver.observe');
      const init = { __proto__: null, buffered: undefined, entryTypes: undefined, type: undefined };

      if (dictionary !== undefined) {
        const buffered = dictionary.buffered;
        init.buffered = buffered === undefined ? undefined : !!buffered;
        const entryTypes = dictionary.entryTypes;
        init.entryTypes = entryTypes === undefined ? undefined
          : toStringSequence(entryTypes, "PerformanceObserver.observe: 'entryTypes'");
        const type = dictionary.type;
        init.type = type === undefined ? undefined : `${type}`;
      }

      if (init.entryTypes === undefined && init.type === undefined) {
        throw typeError("PerformanceObserver.observe: give 'entryTypes' or 'type'.");
      }

      if (init.entryTypes !== undefined && (init.type !== undefined || init.buffered !== undefined)) {
        throw typeError("PerformanceObserver.observe: 'entryTypes' cannot be combined with 'type' or 'buffered'.");
      }

      if (state.type === 'undefined') {
        state.type = init.entryTypes !== undefined ? 'multiple' : 'single';
      }

      if ((state.type === 'single' && init.entryTypes !== undefined) ||
          (state.type === 'multiple' && init.type !== undefined)) {
        throw new DOMException('PerformanceObserver.observe: an observer cannot switch between ' +
                               "'entryTypes' and 'type'.", 'InvalidModificationError');
      }

      state.requiresDroppedEntries = true;
      let registration = registrationOf(this);

      if (state.type === 'multiple') {
        const types = newList();

        for (let i = 0; i < init.entryTypes.length; i++) {
          if (isSupportedEntryType(init.entryTypes[i])) {
            listAppend(types, init.entryTypes[i]);
          }
        }

        if (types.length === 0) {
          return undefined;
        }

        const entry = { __proto__: null, entryTypes: types, type: undefined, buffered: undefined };

        if (registration !== undefined) {
          registration.options = newList();
          listAppend(registration.options, entry);
        } else {
          const list = newList();
          listAppend(list, entry);
          listAppend(registeredObservers, { __proto__: null, observer: this, options: list });
        }

        return undefined;
      }

      if (!isSupportedEntryType(init.type)) {
        return undefined;
      }

      const entry = { __proto__: null, entryTypes: undefined, type: init.type, buffered: init.buffered };

      if (registration !== undefined) {
        let replaced = false;

        for (let i = 0; i < registration.options.length; i++) {
          if (registration.options[i].type === init.type) {
            registration.options[i] = entry;
            replaced = true;
          }
        }

        if (!replaced) {
          listAppend(registration.options, entry);
        }
      } else {
        const list = newList();
        listAppend(list, entry);
        registration = { __proto__: null, observer: this, options: list };
        listAppend(registeredObservers, registration);
      }

      if (init.buffered) {
        for (let i = 0; i < userTimingBuffer.length; i++) {
          if (WeakMapGet(entryRecords, userTimingBuffer[i]).entryType === init.type) {
            listAppend(state.buffer, userTimingBuffer[i]);
          }
        }

        queueObserverTask();
      }

      return undefined;
    }

    disconnect() {
      const state = WeakMapGet(observerStates, this);

      if (state === undefined) {
        return notBranded('PerformanceObserver', 'disconnect', this, arguments);
      }

      for (let i = 0; i < registeredObservers.length; i++) {
        if (registeredObservers[i].observer === this) {
          for (let j = i; j + 1 < registeredObservers.length; j++) {
            registeredObservers[j] = registeredObservers[j + 1];
          }

          registeredObservers.length = registeredObservers.length - 1;
          break;
        }
      }

      state.buffer = newList();
      return undefined;
    }

    takeRecords() {
      const state = WeakMapGet(observerStates, this);

      if (state === undefined) {
        return notBranded('PerformanceObserver', 'takeRecords', this, arguments);
      }

      const records = state.buffer;
      state.buffer = newList();
      return toArray(records);
    }

    static get supportedEntryTypes() {
      return kSupportedEntryTypes;
    }
  }

  defineInterface(PerformanceObserver, 'PerformanceObserver', undefined);

  // PerformanceObserverEntryList -> its entries (a list).
  const observerEntryLists = new WeakMapCtor();

  class PerformanceObserverEntryList {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    getEntries() {
      const entries = WeakMapGet(observerEntryLists, this);
      return entries !== undefined ? filterEntries(entries, undefined, undefined)
        : notBranded('PerformanceObserverEntryList', 'getEntries', this, arguments);
    }

    getEntriesByType(type) {
      const entries = WeakMapGet(observerEntryLists, this);

      if (entries === undefined) {
        return notBranded('PerformanceObserverEntryList', 'getEntriesByType', this, arguments);
      }

      requireArguments(arguments.length, 1, 'PerformanceObserverEntryList.getEntriesByType');
      return filterEntries(entries, undefined, `${type}`);
    }

    getEntriesByName(name, type = undefined) {
      const entries = WeakMapGet(observerEntryLists, this);

      if (entries === undefined) {
        return notBranded('PerformanceObserverEntryList', 'getEntriesByName', this, arguments);
      }

      requireArguments(arguments.length, 1, 'PerformanceObserverEntryList.getEntriesByName');
      return filterEntries(entries, `${name}`, type === undefined ? undefined : `${type}`);
    }
  }

  defineInterface(PerformanceObserverEntryList, 'PerformanceObserverEntryList', undefined);

  // ---- Performance ----

  class Performance {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    now() {
      if (this !== performanceObject) {
        return notBranded('Performance', 'now', this, arguments);
      }

      return now();
    }

    get timeOrigin() {
      return this === performanceObject ? nativeTimeOrigin()
        : notBranded('Performance', 'timeOrigin', this, arguments);
    }

    toJSON() {
      if (this !== performanceObject) {
        return notBranded('Performance', 'toJSON', this, arguments);
      }

      const json = {};
      defineData(json, 'timeOrigin', nativeTimeOrigin());
      return json;
    }

    getEntries() {
      return this === performanceObject ? filterEntries(userTimingBuffer, undefined, undefined)
        : notBranded('Performance', 'getEntries', this, arguments);
    }

    getEntriesByType(type) {
      if (this !== performanceObject) {
        return notBranded('Performance', 'getEntriesByType', this, arguments);
      }

      requireArguments(arguments.length, 1, 'Performance.getEntriesByType');
      return filterEntries(userTimingBuffer, undefined, `${type}`);
    }

    getEntriesByName(name, type = undefined) {
      if (this !== performanceObject) {
        return notBranded('Performance', 'getEntriesByName', this, arguments);
      }

      requireArguments(arguments.length, 1, 'Performance.getEntriesByName');
      return filterEntries(userTimingBuffer, `${name}`, type === undefined ? undefined : `${type}`);
    }

    mark(markName, markOptions = undefined) {
      if (this !== performanceObject) {
        return notBranded('Performance', 'mark', this, arguments);
      }

      requireArguments(arguments.length, 1, 'Performance.mark');
      const entry = createMark(PerformanceMark.prototype, markName, markOptions, 'Performance.mark');
      queueEntry(entry);
      listAppend(userTimingBuffer, entry);
      return entry;
    }

    clearMarks(markName = undefined) {
      if (this !== performanceObject) {
        return notBranded('Performance', 'clearMarks', this, arguments);
      }

      clearUserTiming('mark', markName === undefined ? undefined : `${markName}`);
      return undefined;
    }

    measure(measureName, startOrMeasureOptions = undefined, endMark = undefined) {
      if (this !== performanceObject) {
        return notBranded('Performance', 'measure', this, arguments);
      }

      requireArguments(arguments.length, 1, 'Performance.measure');
      const where = 'Performance.measure';
      const name = `${measureName}`;
      // (DOMString or PerformanceMeasureOptions): undefined, null and
      // objects are the dictionary (members in lexicographic order).
      let options;
      let startString;

      if (startOrMeasureOptions === undefined || startOrMeasureOptions === null || isObject(startOrMeasureOptions)) {
        const dictionary = toDictionary(startOrMeasureOptions, where);
        options = { __proto__: null, detail: undefined, duration: undefined, end: undefined, start: undefined };

        if (dictionary !== undefined) {
          options.detail = dictionary.detail;
          const duration = dictionary.duration;
          options.duration = duration === undefined ? undefined : toTimeStamp(duration, `${where}: 'duration'`);
          const end = dictionary.end;
          options.end = end === undefined ? undefined : toMarkOrTime(end, `${where}: 'end'`);
          const start = dictionary.start;
          options.start = start === undefined ? undefined : toMarkOrTime(start, `${where}: 'start'`);
        }
      } else {
        startString = `${startOrMeasureOptions}`;
      }

      const end = endMark === undefined ? undefined : toMarkOrTime(endMark, `${where}: endMark`);
      const hasOptions = options !== undefined &&
        (options.start !== undefined || options.end !== undefined || options.duration !== undefined ||
         options.detail !== undefined);

      if (hasOptions) {
        if (end !== undefined) {
          throw typeError(`${where}: an end mark cannot be combined with a dictionary.`);
        }

        if (options.start === undefined && options.end === undefined) {
          throw typeError(`${where}: the dictionary needs 'start' or 'end'.`);
        }

        if (options.start !== undefined && options.duration !== undefined && options.end !== undefined) {
          throw typeError(`${where}: 'start', 'duration' and 'end' cannot all be given.`);
        }
      }

      let endTime;

      if (end !== undefined) {
        endTime = markToTimestamp(end, where);
      } else if (hasOptions && options.end !== undefined) {
        endTime = markToTimestamp(options.end, where);
      } else if (hasOptions && options.start !== undefined && options.duration !== undefined) {
        endTime = markToTimestamp(options.start, where) + markToTimestamp(options.duration, where);
      } else {
        endTime = now();
      }

      let startTime;

      if (hasOptions && options.start !== undefined) {
        startTime = markToTimestamp(options.start, where);
      } else if (hasOptions && options.duration !== undefined && options.end !== undefined) {
        startTime = endTime - markToTimestamp(options.duration, where);
      } else if (startString !== undefined) {
        startTime = markToTimestamp(startString, where);
      } else {
        startTime = 0;
      }

      const detail = hasOptions ? cloneDetail(options.detail, where) : null;
      const entry = makeEntry(PerformanceMeasure.prototype, name, 'measure', startTime, endTime - startTime, detail);
      queueEntry(entry);
      listAppend(userTimingBuffer, entry);
      return entry;
    }

    clearMeasures(measureName = undefined) {
      if (this !== performanceObject) {
        return notBranded('Performance', 'clearMeasures', this, arguments);
      }

      clearUserTiming('measure', measureName === undefined ? undefined : `${measureName}`);
      return undefined;
    }
  }

  function clearUserTiming(type, name) {
    const kept = newList();

    for (let i = 0; i < userTimingBuffer.length; i++) {
      const r = WeakMapGet(entryRecords, userTimingBuffer[i]);

      if (r.entryType !== type || (name !== undefined && r.name !== name)) {
        listAppend(kept, userTimingBuffer[i]);
      }
    }

    userTimingBuffer = kept;
  }

  ObjectSetPrototypeOf(Performance, EventTarget);
  ObjectSetPrototypeOf(Performance.prototype, EventTarget.prototype);
  defineInterface(Performance, 'Performance', undefined);

  // One per realm, frozen like navigator (its state is not on the object).
  const performanceObject = createPlatformObject(Performance.prototype, kPlatformObject);
  WeakMapSet(eventTargets, performanceObject, new MapCtor());
  ObjectFreeze(performanceObject);

  // ------------------------------------------------------------------
  // crypto (Web Cryptography API), Phase 10.6
  // ------------------------------------------------------------------

  // Digests, by normalized name (the algorithms registered for "digest").
  // Numbers are runtime/Crypto.h's Hash.
  const kDigestAlgorithms = { __proto__: null, 'SHA-1': 0, 'SHA-256': 1, 'SHA-384': 2, 'SHA-512': 3 };
  // The "normalize an algorithm" steps for "digest": an AlgorithmIdentifier
  // (an object, or a string as { name }) to its native hash selector, or a
  // thrown TypeError (no name) or NotSupportedError (unknown name).
  function normalizeDigestAlgorithm(algorithm) {
    let name;

    if (isObject(algorithm)) {
      const value = algorithm.name;

      if (value === undefined) {
        throw typeError("SubtleCrypto: the algorithm needs a 'name'.");
      }

      name = `${value}`;
    } else {
      name = `${algorithm}`;
    }

    // Bound the work before looking up or copying a caller-provided name.
    // The only registered names are SHA-1, SHA-256, SHA-384 and SHA-512.
    if (name.length === 5 || name.length === 7) {
      const direct = kDigestAlgorithms[name];
      if (direct !== undefined) {
        return direct;
      }

      if ((name[0] === 's' || name[0] === 'S') &&
          (name[1] === 'h' || name[1] === 'H') &&
          (name[2] === 'a' || name[2] === 'A')) {
        const hash = kDigestAlgorithms['SHA' + StringPrototypeSlice(name, 3)];
        if (hash !== undefined) {
          return hash;
        }
      }
    }

    throw new DOMException('SubtleCrypto: unsupported digest algorithm.', 'NotSupportedError');
  }

  // A promise of this realm, resolved or rejected in a task of its own, as
  // the Web Cryptography API resolves its promises.
  function settleInTask(work) {
    return new PromiseCtor((resolve, reject) => {
      let outcome;
      let failed = false;

      try {
        outcome = work();
      } catch (error) {
        failed = true;
        outcome = error;
      }

      queueTask(() => (failed ? reject(outcome) : resolve(outcome)));
    });
  }

  // CryptoKey -> its record (made by the key operations of Phase 10.6.1).
  const cryptoKeys = new WeakMapCtor();

  // Share only immutable private key material. Rebuild public views from
  // internal fields so mutated metadata and getters never enter a message.
  function cloneKeyRecord(key) {
    let algorithm;
    let usages;
    if (key.hash !== undefined) {
      algorithm = { name: 'HMAC', hash: { name: digestNames[key.hash] }, length: key.length };
      usages = hmacUsages(key.sign, key.verify);
    } else if (key.alg !== undefined) {
      algorithm = { name: key.name, length: bufferLength(key.bytes) * 8 };
      usages = aesUsages(key.encrypt, key.decrypt, key.wrapKey, key.unwrapKey);
    } else {
      algorithm = { name: key.name };
      usages = key.deriveKey && key.deriveBits ? ['deriveKey', 'deriveBits']
                                             : [key.deriveKey ? 'deriveKey' : 'deriveBits'];
    }
    return { __proto__: null, ...key, algorithm, usages: ObjectFreeze(usages) };
  }

  class CryptoKey {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get type() {
      const r = WeakMapGet(cryptoKeys, this);
      return r !== undefined ? r.type : notBranded('CryptoKey', 'type', this, arguments);
    }

    get extractable() {
      const r = WeakMapGet(cryptoKeys, this);
      return r !== undefined ? r.extractable : notBranded('CryptoKey', 'extractable', this, arguments);
    }

    get algorithm() {
      const r = WeakMapGet(cryptoKeys, this);
      return r !== undefined ? r.algorithm : notBranded('CryptoKey', 'algorithm', this, arguments);
    }

    get usages() {
      const r = WeakMapGet(cryptoKeys, this);
      return r !== undefined ? r.usages : notBranded('CryptoKey', 'usages', this, arguments);
    }
  }

  defineInterface(CryptoKey, 'CryptoKey', undefined);

  const digestNames = ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'];

  function secretAlgorithm(algorithm) {
    const value = isObject(algorithm) ? algorithm.name : algorithm;
    if (value === undefined) {
      throw typeError('Expected an algorithm name.');
    }
    const name = `${value}`;
    if (name.length === 4 && StringPrototypeToLowerCase(name) === 'hkdf') {
      return 'HKDF';
    }
    if (name.length === 6 && StringPrototypeToLowerCase(name) === 'pbkdf2') {
      return 'PBKDF2';
    }
    if (name.length === 6 && StringPrototypeToLowerCase(name) === 'aes-kw') return 'AES-KW';
    if (name.length === 7) {
      const lower = StringPrototypeToLowerCase(name);
      if (lower === 'aes-gcm') return 'AES-GCM';
      if (lower === 'aes-cbc') return 'AES-CBC';
      if (lower === 'aes-ctr') return 'AES-CTR';
    }
    if (name.length === 4 && StringPrototypeToLowerCase(name) === 'hmac') {
      return 'HMAC';
    }
    throw new DOMException('Unsupported algorithm.', 'NotSupportedError');
  }

  const hmacJwkNames = ['HS1', 'HS256', 'HS384', 'HS512'];
  const base64UrlOptions = { __proto__: null, alphabet: 'base64url', omitPadding: true };

  function readSecretJwk(jwk, internal = false) {
    if (!isObject(jwk) || isBufferSource(jwk)) {
      throw typeError('Expected a JSON Web Key.');
    }

    const alg = jwk.alg;
    const ext = jwk.ext;
    const encoded = jwk.k;
    const ops = jwk.key_ops;
    const allowed = ObjectCreate(null);
    if (ops !== undefined) {
      if (!isObject(ops)) {
        throw typeError('Expected iterable key_ops.');
      }
      function addUsage(item) {
        const usage = `${item}`;
        if (allowed[usage]) {
          throw new DOMException('Duplicate key operation.', 'DataError');
        }
        allowed[usage] = true;
      }
      if (internal) {
        for (let i = 0; i < ops.length; ++i) {
          if (typeof ops[i] !== 'string') throw typeError('Invalid key operation.');
          addUsage(ops[i]);
        }
      } else {
        for (const item of ops) addUsage(item);
      }
    }
    const kty = jwk.kty;
    const use = jwk.use;
    if (kty !== 'oct' || typeof encoded !== 'string' || encoded.length === 0) {
      throw new DOMException('Invalid secret JSON Web Key.', 'DataError');
    }

    let decoded;
    try {
      decoded = Uint8ArrayFromBase64(encoded, base64UrlOptions);
    } catch {
      throw new DOMException('Invalid base64url key.', 'DataError');
    }
    // Reject padding, ignored whitespace and noncanonical trailing bits.
    if (Uint8ArrayToBase64(decoded, base64UrlOptions) !== encoded) {
      throw new DOMException('Invalid base64url key.', 'DataError');
    }
    return { __proto__: null, bytes: typedArrayBuffer(decoded), alg, ext, use,
             allowed: ops === undefined ? undefined : allowed };
  }

  function hmacUsages(sign, verify) {
    return sign && verify ? ['sign', 'verify'] : [sign ? 'sign' : 'verify'];
  }

  function makeSecretKey(algorithm, extractable, usages, data, jwk) {
    if (!isObject(usages)) {
      throw typeError('Expected an iterable of key usages.');
    }
    let sign = false;
    let verify = false;
    let encrypt = false;
    let decrypt = false;
    let deriveBits = false;
    let deriveKey = false;
    let wrapKey = false;
    let unwrapKey = false;
    for (const item of usages) {
      const usage = `${item}`;
      if (usage === 'sign') {
        sign = true;
      } else if (usage === 'verify') {
        verify = true;
      } else if (usage === 'encrypt') {
        encrypt = true;
      } else if (usage === 'decrypt') {
        decrypt = true;
      } else if (usage === 'deriveKey') {
        deriveKey = true;
      } else if (usage === 'deriveBits') {
        deriveBits = true;
      } else if (usage === 'wrapKey') {
        wrapKey = true;
      } else if (usage === 'unwrapKey') {
        unwrapKey = true;
      } else {
        throw typeError('Invalid key usage.');
      }
    }

    const generating = data === undefined && jwk === undefined;
    let bytes = null;
    if (!generating) {
      bytes = jwk === undefined ? copyBufferSource(data) : jwk.bytes;
    }
    const name = secretAlgorithm(algorithm);
    if (name === 'HKDF' || name === 'PBKDF2') {
      if (generating || jwk !== undefined) {
        throw new DOMException('Derivation keys require raw input.', 'NotSupportedError');
      }
      if (extractable || wrapKey || unwrapKey || sign || verify || encrypt || decrypt || (!deriveKey && !deriveBits)) {
        throw new DOMException('Expected a non-extractable derivation key.', 'SyntaxError');
      }
      const key = createPlatformObject(CryptoKey.prototype, kPlatformObject);
      const operations = deriveKey && deriveBits ? ['deriveKey', 'deriveBits']
                                                : [deriveKey ? 'deriveKey' : 'deriveBits'];
      WeakMapSet(cryptoKeys, key, {
        __proto__: null, bytes, name, deriveKey, deriveBits, type: 'secret', extractable: false,
        algorithm: { name }, usages: ObjectFreeze(operations),
      });
      return key;
    }
    if (name !== 'HMAC') {
      if (deriveKey || deriveBits || sign || verify || (!encrypt && !decrypt && !wrapKey && !unwrapKey) ||
          (name === 'AES-KW' && (encrypt || decrypt))) {
        throw new DOMException('Invalid AES key usages.', 'SyntaxError');
      }
      let length;
      if (generating) {
        length = MathTrunc(+algorithm.length);
        if (!(length >= 0 && length <= 65535)) {
          throw typeError('Expected an AES key length.');
        }
      } else {
        length = bufferLength(bytes) * 8;
      }
      if (length !== 128 && length !== 192 && length !== 256) {
        throw new DOMException('Invalid AES key length.', generating ? 'OperationError' : 'DataError');
      }
      const alg = `A${length}${StringPrototypeSlice(name, 4)}`;
      if (jwk !== undefined && ((jwk.use !== undefined && jwk.use !== 'enc') ||
          (jwk.alg !== undefined && jwk.alg !== alg) || (jwk.ext !== undefined && !jwk.ext && extractable) ||
          (jwk.allowed !== undefined && ((encrypt && !jwk.allowed.encrypt) || (decrypt && !jwk.allowed.decrypt) ||
          (wrapKey && !jwk.allowed.wrapKey) || (unwrapKey && !jwk.allowed.unwrapKey))))) {
        throw new DOMException('Incompatible AES key parameters.', 'DataError');
      }
      if (generating) {
        bytes = generateKeyBytes(length / 8);
        if (bytes === null) {
          throw new DOMException('Key generation failed.', 'OperationError');
        }
      }
      const key = createPlatformObject(CryptoKey.prototype, kPlatformObject);
      WeakMapSet(cryptoKeys, key, {
        __proto__: null, bytes, alg, name, encrypt, decrypt, wrapKey, unwrapKey, type: 'secret', extractable: !!extractable,
        algorithm: { name, length },
        usages: ObjectFreeze(aesUsages(encrypt, decrypt, wrapKey, unwrapKey)),
      });
      return key;
    }
    const hashValue = isObject(algorithm) ? algorithm.hash : undefined;
    if (hashValue === undefined) {
      throw typeError('HMAC requires a hash.');
    }
    const requested = algorithm.length;
    const hash = normalizeDigestAlgorithm(hashValue);
    // The default generated key length is the SHA compression block size.
    const bits = generating ? (hash < 2 ? 512 : 1024) : bufferLength(bytes) * 8;
    const length = requested === undefined ? bits : MathTrunc(+requested);
    if (!(length >= 0 && length <= 0xFFFFFFFF)) {
      throw typeError('Invalid HMAC key length.');
    }
    if (deriveKey || deriveBits || wrapKey || unwrapKey || encrypt || decrypt || (!sign && !verify)) {
      throw new DOMException('Expected sign or verify usage.', 'SyntaxError');
    }
    if (jwk !== undefined) {
      const allowed = jwk.allowed;
      if ((jwk.use !== undefined && jwk.use !== 'sig') ||
          (jwk.alg !== undefined && jwk.alg !== hmacJwkNames[hash]) ||
          (jwk.ext !== undefined && !jwk.ext && extractable) ||
          (allowed !== undefined && ((sign && !allowed.sign) || (verify && !allowed.verify)))) {
        throw new DOMException('Incompatible HMAC key parameters.', 'DataError');
      }
    }
    if (generating) {
      if (length === 0) {
        throw new DOMException('HMAC keys must be nonempty.', 'OperationError');
      }
      bytes = generateKeyBytes(MathCeil(length / 8));
      if (bytes === null) {
        throw new DOMException('Key generation failed.', 'OperationError');
      }
    } else if (bits === 0 || length > bits || length <= bits - 8) {
      throw new DOMException('Invalid raw HMAC key length.', 'DataError');
    }

    if (length % 8 !== 0) {
      const view = new Uint8ArrayCtor(bytes);
      view[MathTrunc(length / 8)] &= 0xFF << (8 - length % 8);
    }

    const key = createPlatformObject(CryptoKey.prototype, kPlatformObject);
    WeakMapSet(cryptoKeys, key, {
      __proto__: null, bytes, hash, length, sign, verify, type: 'secret', extractable: !!extractable,
      algorithm: { name: 'HMAC', hash: { name: digestNames[hash] }, length },
      usages: ObjectFreeze(hmacUsages(sign, verify)),
    });
    return key;
  }

  async function keyDerivation(operation, algorithm, baseKey, length, target, extractable, usages) {
    const record = WeakMapGet(cryptoKeys, baseKey);
    if (record === undefined) {
      throw typeError('Expected a CryptoKey.');
    }
    const name = secretAlgorithm(algorithm);
    if (name !== 'HKDF' && name !== 'PBKDF2') {
      throw new DOMException('Expected a derivation algorithm.', 'NotSupportedError');
    }
    const hashValue = algorithm.hash;
    if (hashValue === undefined) {
      throw typeError('Expected a hash algorithm.');
    }
    const hash = normalizeDigestAlgorithm(hashValue);
    const hkdf = name === 'HKDF';
    const info = hkdf ? algorithm.info : emptyAad;
    const iterations = hkdf ? 0 : MathTrunc(+algorithm.iterations);
    const salt = algorithm.salt;
    if (!isBufferSource(salt) || !isBufferSource(info) || !(iterations >= 0 && iterations <= 0xFFFFFFFF)) {
      throw typeError('Invalid key derivation parameters.');
    }
    if (record.name !== name || !record[operation]) {
      throw new DOMException('Key does not allow this operation.', 'InvalidAccessError');
    }
    let params;
    if (operation === 'deriveKey') {
      const type = secretAlgorithm(target);
      params = { __proto__: null, name: type };
      if (type === 'HMAC') {
        const id = normalizeDigestAlgorithm(target.hash);
        params.hash = digestNames[id];
        const bits = target.length;
        length = bits === undefined ? (id < 2 ? 512 : 1024) : MathTrunc(+bits);
        params.length = length;
      } else if (type === 'AES-GCM' || type === 'AES-CBC' || type === 'AES-CTR' || type === 'AES-KW') {
        length = MathTrunc(+target.length);
        if (length !== 128 && length !== 192 && length !== 256) {
          throw new DOMException('Invalid derived AES key length.', 'OperationError');
        }
      } else {
        throw new DOMException('Unsupported target algorithm.', 'NotSupportedError');
      }
    } else {
      length = toUnsignedLong(length);
    }
    const hashBytes = hash === 0 ? 20 : hash === 1 ? 32 : hash === 2 ? 48 : 64;
    if (!(length > 0 && length <= 0xFFFFFFFF) || length % 8 !== 0 ||
        (hkdf ? length / 8 > 255 * hashBytes : iterations === 0)) {
      throw new DOMException('Invalid derivation length or iterations.', 'OperationError');
    }
    // Validate target keys before dispatch. Only the native completion
    // writes to the destination, which remains private until success.
    let output = new ArrayBufferCtor(length / 8);
    let key;
    if (params !== undefined) {
      key = makeSecretKey(params, extractable, usages, output);
      output = WeakMapGet(cryptoKeys, key).bytes;
    }
    if (!await nativeDerive(hkdf, hash, iterations | 0, record.bytes, salt, info, output)) {
      throw new DOMException('Key derivation failed.', 'OperationError');
    }
    return key === undefined ? output : key;
  }

  function aesUsages(encrypt, decrypt, wrapKey, unwrapKey) {
    const list = [];
    function append(value) {
      ObjectDefineProperty(list, list.length, {
        __proto__: null, value, writable: true, enumerable: true, configurable: true,
      });
    }
    if (encrypt) append('encrypt');
    if (decrypt) append('decrypt');
    if (wrapKey) append('wrapKey');
    if (unwrapKey) append('unwrapKey');
    return list;
  }

  const emptyAad = new Uint8ArrayCtor(0);

  function aesOperation(operation, algorithm, key, data, normalizedName) {
    const record = WeakMapGet(cryptoKeys, key);
    if (record === undefined || !isBufferSource(data)) {
      throw typeError('Expected a CryptoKey and a buffer source.');
    }
    const name = normalizedName ?? secretAlgorithm(algorithm);
    const decrypt = operation === 'decrypt' || operation === 'unwrapKey';
    if (name === 'AES-KW' && (operation === 'wrapKey' || operation === 'unwrapKey')) {
      if (record.name !== name || !record[operation]) {
        throw new DOMException('Incompatible wrapping key.', 'InvalidAccessError');
      }
      const result = nativeAesWrap(decrypt, record.bytes, data);
      if (result === null) {
        throw new DOMException('AES-KW operation failed.', 'OperationError');
      }
      return result;
    }
    if (name === 'AES-CBC' || name === 'AES-CTR') {
      const ctr = name === 'AES-CTR';
      const vector = ctr ? algorithm.counter : algorithm.iv;
      if (!isBufferSource(vector)) {
        throw typeError('Expected an AES initialization vector or counter.');
      }
      const bits = ctr ? MathTrunc(+algorithm.length) : 0;
      if (!(bits >= 0 && bits <= 255)) {
        throw typeError('Invalid counter length.');
      }
      if (record.name !== name || !record[operation]) {
        throw new DOMException('Incompatible AES key.', 'InvalidAccessError');
      }
      if (ctr && (!bits || bits > 128)) {
        throw new DOMException('Invalid counter length.', 'OperationError');
      }
      const result = nativeAesBlocks(decrypt, bits, record.bytes, vector, data);
      if (result === null) {
        throw new DOMException('AES operation failed.', 'OperationError');
      }
      return result[1] === bufferLength(result[0]) ? result[0] : moveBuffer(result[0], result[1]);
    }
    if (name !== 'AES-GCM') {
      throw new DOMException('Unsupported cipher.', 'NotSupportedError');
    }
    const aad = algorithm.additionalData;
    const iv = algorithm.iv;
    if (!isBufferSource(iv) || (aad !== undefined && !isBufferSource(aad))) {
      throw typeError('Expected buffer sources for iv and additionalData.');
    }
    const requested = algorithm.tagLength;
    const bits = requested === undefined ? 128 : MathTrunc(+requested);
    if (!(bits >= 0 && bits <= 255)) {
      throw typeError('Invalid tag length.');
    }
    if (record.name !== name || !record[operation]) {
      throw new DOMException('Key usage disallows this operation.', 'InvalidAccessError');
    }
    if (bits < 96 || bits > 128 || bits % 8 !== 0) {
      throw new DOMException('Unsupported AES-GCM tag length.', 'OperationError');
    }
    const result = nativeAesGcm(decrypt, record.bytes, iv,
                                aad === undefined ? emptyAad : aad, data, bits / 8);
    if (result === null) {
      throw new DOMException('AES-GCM operation failed.', 'OperationError');
    }
    return result;
  }

  function hmacOperation(operation, algorithm, key, data, signature) {
    const record = WeakMapGet(cryptoKeys, key);
    if (record === undefined || !isBufferSource(data) ||
        (operation === 'verify' && !isBufferSource(signature))) {
      throw typeError('Expected an HMAC key and buffer sources.');
    }
    if (secretAlgorithm(algorithm) !== 'HMAC') {
      throw new DOMException('Unsupported signature algorithm.', 'NotSupportedError');
    }
    if (!record[operation]) {
      throw new DOMException('Key usage disallows this operation.', 'InvalidAccessError');
    }
    const result = operation === 'sign'
      ? nativeHmac(record.hash, record.bytes, data)
      : nativeHmac(record.hash, record.bytes, data, signature);
    if (result === null) {
      throw new DOMException('HMAC failed.', 'OperationError');
    }
    return result;
  }

  function exportSecret(encoding, key) {
    const record = WeakMapGet(cryptoKeys, key);
    if (record === undefined) {
      throw typeError('Expected a CryptoKey.');
    }
    // Web Crypto checks operation support before extractability.
    if (record.name === 'HKDF' || record.name === 'PBKDF2') {
      throw new DOMException('Derivation keys cannot be exported.', 'NotSupportedError');
    }
    if (!record.extractable) {
      throw new DOMException('Key is not extractable.', 'InvalidAccessError');
    }
    if (encoding === 'jwk') {
      return {
        kty: 'oct', alg: record.alg ?? hmacJwkNames[record.hash], ext: true,
        key_ops: record.alg === undefined ? hmacUsages(record.sign, record.verify)
                                           : aesUsages(record.encrypt, record.decrypt, record.wrapKey, record.unwrapKey),
        k: Uint8ArrayToBase64(new Uint8ArrayCtor(record.bytes), base64UrlOptions),
      };
    }
    if (encoding !== 'raw') {
      throw new DOMException('Unsupported key format.', 'NotSupportedError');
    }
    return copyBufferSource(record.bytes);
  }

  function unwrapJwk(bytes) {
    try {
      const decoder = new TextDecoder('utf-8', { __proto__: null, fatal: true });
      const jwk = JSONParse(decodeStreamChunk(decoder, bytes));
      if (!isObject(jwk) || isArray(jwk)) throw typeError('Invalid JWK.');
      ObjectSetPrototypeOf(jwk, null);
      if (jwk.key_ops !== undefined && !isArray(jwk.key_ops)) throw typeError('Invalid key_ops.');
      return readSecretJwk(jwk, true);
    } catch {
      throw new DOMException('Invalid wrapped JSON Web Key.', 'DataError');
    }
  }

  // A promise-returning operation reports a failed brand check (as every
  // other exception) by a rejected promise (WebIDL).
  function subtleNotBranded(member, self, args) {
    try {
      return notBranded('SubtleCrypto', member, self, args);
    } catch (error) {
      return new PromiseCtor((resolve, reject) => reject(error));
    }
  }

  class SubtleCrypto {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    digest(algorithm, data) {
      if (this !== subtleObject) {
        return subtleNotBranded('digest', this, arguments);
      }

      const count = arguments.length;
      return settleInTask(() => {
        requireArguments(count, 2, 'SubtleCrypto.digest');
        // WebIDL first (the BufferSource type), then the standard's steps:
        // normalize (which can run user code), then copy the bytes.
        if (!isBufferSource(data)) {
          throw typeError('SubtleCrypto.digest: data is not an ArrayBuffer or a view of one.');
        }

        const hash = normalizeDigestAlgorithm(algorithm);
        const digest = nativeDigest(hash, data);

        if (digest === null) {
          throw typeError('SubtleCrypto.digest: data is a view of shared memory.');
        }

        return digest;
      });
    }

    encrypt(algorithm, key, data) {
      if (this !== subtleObject) {
        return subtleNotBranded('encrypt', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 3, 'SubtleCrypto.encrypt');
        return aesOperation('encrypt', algorithm, key, data);
      });
    }

    decrypt(algorithm, key, data) {
      if (this !== subtleObject) {
        return subtleNotBranded('decrypt', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 3, 'SubtleCrypto.decrypt');
        return aesOperation('decrypt', algorithm, key, data);
      });
    }

    sign(algorithm, key, data) {
      if (this !== subtleObject) {
        return subtleNotBranded('sign', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 3, 'SubtleCrypto.sign');
        return hmacOperation('sign', algorithm, key, data);
      });
    }

    verify(algorithm, key, signature, data) {
      if (this !== subtleObject) {
        return subtleNotBranded('verify', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 4, 'SubtleCrypto.verify');
        return hmacOperation('verify', algorithm, key, data, signature);
      });
    }

    generateKey(algorithm, extractable, keyUsages) {
      if (this !== subtleObject) {
        return subtleNotBranded('generateKey', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 3, 'SubtleCrypto.generateKey');
        return makeSecretKey(algorithm, extractable, keyUsages);
      });
    }

    deriveKey(algorithm, baseKey, derivedKeyType, extractable, keyUsages) {
      if (this !== subtleObject) {
        return subtleNotBranded('deriveKey', this, arguments);
      }
      if (arguments.length < 5) {
        return rejectedPromise(typeError('SubtleCrypto.deriveKey requires five arguments.'));
      }
      return keyDerivation('deriveKey', algorithm, baseKey, undefined, derivedKeyType, extractable, keyUsages);
    }

    deriveBits(algorithm, baseKey, length = undefined) {
      if (this !== subtleObject) {
        return subtleNotBranded('deriveBits', this, arguments);
      }
      if (arguments.length < 2) {
        return rejectedPromise(typeError('SubtleCrypto.deriveBits requires two arguments.'));
      }
      return keyDerivation('deriveBits', algorithm, baseKey, length);
    }

    importKey(format, keyData, algorithm, extractable, keyUsages) {
      if (this !== subtleObject) {
        return subtleNotBranded('importKey', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 5, 'SubtleCrypto.importKey');
        const encoding = `${format}`;
        if (encoding === 'jwk') {
          return makeSecretKey(algorithm, extractable, keyUsages, undefined, readSecretJwk(keyData));
        }
        if (encoding !== 'raw') {
          throw new DOMException('Unsupported key format.', 'NotSupportedError');
        }
        if (!isBufferSource(keyData)) {
          throw typeError('Expected raw key bytes.');
        }
        return makeSecretKey(algorithm, extractable, keyUsages, keyData);
      });
    }

    exportKey(format, key) {
      if (this !== subtleObject) {
        return subtleNotBranded('exportKey', this, arguments);
      }
      return settleInTask(() => {
        requireArguments(arguments.length, 2, 'SubtleCrypto.exportKey');
        const encoding = `${format}`;
        return exportSecret(encoding, key);
      });
    }

    wrapKey(format, key, wrappingKey, wrapAlgorithm) {
      if (this !== subtleObject) return subtleNotBranded('wrapKey', this, arguments);
      return settleInTask(() => {
        requireArguments(arguments.length, 4, 'SubtleCrypto.wrapKey');
        const encoding = `${format}`;
        const name = secretAlgorithm(wrapAlgorithm);
        let data = exportSecret(encoding, key);
        if (encoding === 'jwk') {
          // Never invoke inherited toJSON hooks on the private export.
          ObjectSetPrototypeOf(data, null);
          ObjectSetPrototypeOf(data.key_ops, null);
          let json = JSONStringify(data);
          if (name === 'AES-KW') {
            while (json.length % 8) json += ' ';
          }
          data = utf8Encode(json);
        }
        return aesOperation('wrapKey', wrapAlgorithm, wrappingKey, data, name);
      });
    }

    unwrapKey(format, wrappedKey, unwrappingKey, unwrapAlgorithm, unwrappedKeyAlgorithm, extractable, keyUsages) {
      if (this !== subtleObject) return subtleNotBranded('unwrapKey', this, arguments);
      return settleInTask(() => {
        requireArguments(arguments.length, 7, 'SubtleCrypto.unwrapKey');
        const encoding = `${format}`;
        if (encoding !== 'raw' && encoding !== 'jwk') {
          throw new DOMException('Unsupported key format.', 'NotSupportedError');
        }
        const bytes = aesOperation('unwrapKey', unwrapAlgorithm, unwrappingKey, wrappedKey);
        if (encoding === 'jwk') {
          return makeSecretKey(unwrappedKeyAlgorithm, extractable, keyUsages, undefined, unwrapJwk(bytes));
        }
        return makeSecretKey(unwrappedKeyAlgorithm, extractable, keyUsages, bytes);
      });
    }
  }

  defineInterface(SubtleCrypto, 'SubtleCrypto', undefined);
  const subtleObject = ObjectFreeze(createPlatformObject(SubtleCrypto.prototype, kPlatformObject));

  const kHexDigits = '0123456789abcdef';

  class Crypto {
    constructor() {
      throw typeError('Illegal constructor.');
    }

    get subtle() {
      return this === cryptoObject ? subtleObject : notBranded('Crypto', 'subtle', this, arguments);
    }

    getRandomValues(array) {
      if (this !== cryptoObject) {
        return notBranded('Crypto', 'getRandomValues', this, arguments);
      }

      requireArguments(arguments.length, 1, 'Crypto.getRandomValues');
      const status = nativeGetRandomValues(array);

      if (status === 1) {
        throw new DOMException('Crypto.getRandomValues: the array is not an integer typed array.',
                               'TypeMismatchError');
      }

      if (status === 2) {
        throw makeQuotaExceededError(QuotaExceededError.prototype,
          'Crypto.getRandomValues: the array is longer than 65536 bytes.', null, null);
      }

      if (status === 3) {
        throw typeError('Crypto.getRandomValues: the argument is not an ArrayBufferView.');
      }

      return array;
    }

    randomUUID() {
      if (this !== cryptoObject) {
        return notBranded('Crypto', 'randomUUID', this, arguments);
      }

      const bytes = new Uint8ArrayCtor(16);
      nativeGetRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0F) | 0x40;
      bytes[8] = (bytes[8] & 0x3F) | 0x80;
      let result = '';

      for (let i = 0; i < 16; i++) {
        if (i === 4 || i === 6 || i === 8 || i === 10) {
          result += '-';
        }

        result += kHexDigits[bytes[i] >> 4] + kHexDigits[bytes[i] & 0x0F];
      }

      return result;
    }
  }

  defineInterface(Crypto, 'Crypto', undefined);
  const createUuid = uncurryThis(Crypto.prototype.randomUUID);
  const cryptoObject = ObjectFreeze(createPlatformObject(Crypto.prototype, kPlatformObject));

  // The global attributes: `performance` ([Replaceable]) and `crypto`
  // ([SameObject], read-only).
  const performanceAttributes = {
    get performance() {
      checkGlobal(this);
      return performanceObject;
    },
    set performance(value) {
      checkGlobal(this);
      ObjectDefineProperty(global, 'performance', {
        value, writable: true, enumerable: true, configurable: true,
      });
    },
    get crypto() {
      checkGlobal(this);
      return cryptoObject;
    },
  };

  const performanceAttributeNames = ['performance', 'crypto'];

  for (let i = 0; i < performanceAttributeNames.length; i++) {
    const desc = ObjectGetOwnPropertyDescriptor(performanceAttributes, performanceAttributeNames[i]);
    ObjectDefineProperty(global, performanceAttributeNames[i], {
      get: desc.get, set: desc.set, enumerable: true, configurable: true,
    });
  }

  // ------------------------------------------------------------------
  // Uncaught errors and rejections, called by C++ (WebApis.cpp) in the
  // program's realm only: packages never see or cancel these events.
  // ------------------------------------------------------------------

  // `new ErrorEvent(...)` calls Event through `super()`, that is through
  // ErrorEvent's own prototype, which code in this realm can change. Forge's
  // own events are made with the original parent in place (no user code
  // runs while it is), so reporting an error never runs user code here.
  function makeInternalEvent(ctor, type, init) {
    const parent = ObjectGetPrototypeOf(ctor);

    if (parent === Event) {
      return new ctor(type, init);
    }

    ObjectSetPrototypeOf(ctor, Event);

    try {
      return new ctor(type, init);
    } finally {
      ObjectSetPrototypeOf(ctor, parent);
    }
  }

  function fireTrusted(event) {
    const state = eventStateOf(event);
    state.isTrusted = true;
    return dispatch(global, targetListeners(global), event, state);
  }

  // Returns true if no listener cancelled it (the error is then fatal).
  internals.dispatchError = (error, message, filename, lineno, colno) => fireTrusted(
    makeInternalEvent(ErrorEvent, 'error', {
      __proto__: null, cancelable: true, colno, error, filename, lineno, message,
    }));

  // HTML's "outstanding rejected promises": rejections whose
  // unhandledrejection event was cancelled, so a later handler fires
  // rejectionhandled.
  const outstandingRejections = new WeakSetCtor();

  internals.dispatchUnhandledRejection = (promise, reason) => fireTrusted(
    makeInternalEvent(PromiseRejectionEvent, 'unhandledrejection', {
      __proto__: null, cancelable: true, promise, reason,
    }));

  internals.rememberRejection = (promise) => {
    WeakSetAdd(outstandingRejections, promise);
  };

  internals.dispatchRejectionHandled = (promise, reason) => {
    if (WeakSetHas(outstandingRejections, promise)) {
      WeakSetDelete(outstandingRejections, promise);
      fireTrusted(makeInternalEvent(PromiseRejectionEvent, 'rejectionhandled', {
        __proto__: null, promise, reason,
      }));
    }
  };
})
