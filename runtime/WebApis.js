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
  const SymbolIterator = Symbol.iterator;
  // %IteratorPrototype%, the prototype of WebIDL iterator prototypes.
  const IteratorPrototype = ObjectGetPrototypeOf(ObjectGetPrototypeOf([][SymbolIterator]()));
  const WeakRefCtor = WeakRef;
  const WeakRefDeref = uncurryThis(WeakRef.prototype.deref);
  // Phase 10.4
  const MapDelete = uncurryThis(Map.prototype.delete);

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

  // StructuredSerializeWithTransfer: { handle, ports }.
  function serializeMessage(value, transfer, where) {
    const saved = transferringPorts;
    transferringPorts = newList();

    try {
      const handle = nativeSerialize(value, transfer, where);
      return { __proto__: null, handle, ports: transferringPorts };
    } finally {
      transferringPorts = saved;
    }
  }

  // StructuredDeserializeWithTransfer: the value, and the new MessagePorts
  // (in transfer order) in `out.ports`.
  function deserializeMessage(message, where, out) {
    const savedAdopting = adoptingPorts;
    const savedAdopted = adoptedPorts;
    adoptingPorts = message.ports;
    adoptedPorts = newList();

    try {
      const value = nativeDeserialize(message.handle, where);
      out.ports = adoptedPorts;
      return value;
    } finally {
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
    record.params = newSearchParams(parseForm(queryOf(parts)), record);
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
      WeakMapGet(searchParamsRecords, record.params).list = parseForm(queryOf(parts));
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
      WeakMapGet(searchParamsRecords, record.params).list = parseForm(queryOf(parts));
    }

    get searchParams() {
      const record = WeakMapGet(urlRecords, this);
      return record !== undefined ? record.params : notBranded('URL', 'searchParams', this, arguments);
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
  function iterateToList(value, method, where) {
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

      listAppend(items, result.value);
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

  defineInterface(URLSearchParams, 'URLSearchParams', undefined);

  // @@iterator is the same function as entries (WebIDL), not enumerable.
  ObjectDefineProperty(URLSearchParams.prototype, SymbolIterator, {
    value: URLSearchParams.prototype.entries, writable: true, enumerable: false, configurable: true,
  });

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
