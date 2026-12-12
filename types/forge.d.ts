// Type declarations for the Forge runtime (Phase 8.4).
//
// These describe the globals Forge adds to standard JavaScript: Forge,
// fs, console, the timers, queueMicrotask and print, and (Phase 10) the
// web-standard APIs: DOMException, TextEncoder, TextDecoder, atob, btoa;
// events (Event, EventTarget, CustomEvent, ErrorEvent,
// PromiseRejectionEvent), reportError, self, navigator and the global
// event handlers; and the later Phase 10 APIs (abort, messaging, URL,
// URLPattern, performance, crypto). Use them with
// TypeScript or a JavaScript editor:
//
//   /// <reference path="path/to/forge/types/forge.d.ts" />
//
// or list this file under "files" in tsconfig.json, with "lib": ["es2023"]
// and no "dom" library (Forge has no DOM).
//
// They match the C++ in forge.cpp, runtime/Console.cpp and runtime/Fs.cpp,
// and runtime/WebApis.js for the web APIs.
// When a native function is added or changed, change this file in the same
// commit (rule R2 lists every native in kavach/Ops.h).
//
// Status: Phase 8 preview. `fs` will move to `Forge.fs` in Phase 9 (D14);
// the global `fs` then stays only behind a compatibility option.

export {};

declare global {
  /** The `code` of an error from fs, Forge.env or Kavach (see ForgeError). */
  type ForgeErrorCode =
    | "Unknown"
    | "InvalidArgument"
    | "InvalidOperation"
    | "NotSupported"
    | "NotImplemented"
    | "NotFound"
    | "AlreadyExists"
    | "PermissionDenied"
    | "Busy"
    | "Timeout"
    | "Cancelled"
    | "EndOfFile"
    | "IOError"
    | "OutOfMemory"
    | "BufferTooSmall"
    | "Overflow"
    | "Underflow"
    | "InvalidData"
    | "ParseError"
    | "PlatformError";

  /**
   * An error thrown (or a Promise rejected) by fs, Forge.env or a Kavach
   * refusal. It is an ordinary `Error` (a `TypeError` for a wrong argument
   * type) with extra own properties; which ones are present depends on
   * what failed. Wrong arguments to the timers or to Forge.exit and
   * Forge.exitCode throw a plain TypeError or RangeError without `code`.
   */
  interface ForgeError extends Error {
    code: ForgeErrorCode;
    /** The function that failed, for operating-system errors ("readFileSync"). */
    syscall?: string;
    /** The path involved: as checked by Kavach, or the real path after links. */
    path?: string;
    /** The Windows error number, when `code` is "PlatformError". */
    nativeCode?: number;
    /** The JavaScript name of the refused operation ("fs.readFileSync"), for Kavach refusals. */
    op?: string;
    /** The permission that was missing, for Kavach refusals. */
    permission?: "read" | "write" | "env" | "env (every variable)";
    /** The environment variable involved, for Forge.env refusals. */
    variable?: string;
    /**
     * The package whose permissions refused, when a package's own code was
     * refused (Phase 9.4). Absent when the program itself was refused.
     */
    package?: string;
  }

  /** Signals a script can listen for (Ctrl+C and Ctrl+Break on Windows). */
  type ForgeSignal = "SIGINT" | "SIGBREAK";

  interface ForgeStdStream {
    /**
     * Writes text (as UTF-8) or bytes without a line break. Returns the
     * number of bytes written. Text written to a console shows correctly
     * whatever the console code page.
     */
    write(data: string | Uint8Array | ArrayBuffer): number;
    /** True when this stream is a console window, false for a pipe or file. */
    isTerminal(): boolean;
  }

  interface ForgeEnv {
    /**
     * The value of an environment variable, or undefined when it is not
     * set. Needs `--allow-env=<name>` (or `--allow-env`); otherwise throws
     * a ForgeError with code "PermissionDenied". Names are case-insensitive
     * on Windows.
     */
    get(name: string): string | undefined;
    /** Whether an environment variable is set. Needs the same permission as get(). */
    has(name: string): boolean;
    /** Every environment variable. Needs `--allow-env` with no list. */
    toObject(): Record<string, string>;
  }

  /** The Forge namespace. The object and its sub-objects are frozen. */
  interface ForgeNamespace {
    /** Forge's version, for example "0.1.0". */
    readonly version: string;
    /** The operating system: "windows" (Linux and macOS ports come later). */
    readonly platform: "windows" | "linux" | "darwin";
    /** The arguments after the script name, as typed (frozen). */
    readonly args: readonly string[];
    /**
     * The exit code used when the script ends normally: a whole number
     * from 0 to 255. Setting anything else throws.
     */
    exitCode: number;
    /**
     * Ends the program now with `code` (default: exitCode). Nothing after
     * the call runs, not even `finally` blocks or pending timers; it cannot
     * be caught.
     */
    exit(code?: number): never;
    /**
     * Calls `listener` when the signal arrives. While at least one listener
     * is registered, the signal no longer ends the program (unless the
     * listener calls exit()); a second signal that arrives before the first
     * was handled still ends it at once.
     */
    addSignalListener(signal: ForgeSignal, listener: (signal: ForgeSignal) => void): void;
    removeSignalListener(signal: ForgeSignal, listener: (signal: ForgeSignal) => void): void;
    readonly env: Readonly<ForgeEnv>;
    readonly stdout: Readonly<ForgeStdStream>;
    readonly stderr: Readonly<ForgeStdStream>;
  }

  var Forge: ForgeNamespace;

  // ---------------------------------------------------------------- fs ----

  type ForgeFileType = "file" | "directory" | "symlink" | "other";

  interface ForgeStats {
    size: number;
    type: ForgeFileType;
    isFile: boolean;
    isDirectory: boolean;
    isSymbolicLink: boolean;
    /** The number of hard links. Forge refuses to write a file with more than one. */
    nlink: number;
    mtimeMs: number;
    atimeMs: number;
    ctimeMs: number;
    birthtimeMs: number;
  }

  interface ForgeDirEntry {
    name: string;
    type: ForgeFileType;
  }

  /** Text is written as UTF-8. */
  type ForgeWriteData = string | Uint8Array | ArrayBuffer;
  /** "utf8" (or "utf-8") reads text; anything else, or nothing, reads bytes. */
  type ForgeTextEncoding = "utf8" | "utf-8";

  /**
   * Options are read from the object's own data properties only: inherited
   * properties are ignored, and an accessor property or a Proxy is refused
   * with code "InvalidArgument".
   */
  interface ForgeRecursiveOptions {
    recursive?: boolean;
  }

  interface ForgeReaddirOptions {
    withFileTypes?: boolean;
  }

  /**
   * The filesystem. Every path is checked by Kavach: reading needs
   * `--allow-read`, changing needs `--allow-write`, and a refusal throws
   * (or, for the Promise-returning functions, rejects) a ForgeError with
   * code "PermissionDenied" or "InvalidArgument". Paths must be strings.
   */
  interface ForgeFs {
    readFileSync(path: string, encoding: ForgeTextEncoding): string;
    readFileSync(path: string, encoding?: undefined): Uint8Array;
    readFile(path: string, encoding: ForgeTextEncoding): Promise<string>;
    readFile(path: string, encoding?: undefined): Promise<Uint8Array>;

    /** Creates or replaces the file. Refused through a link or for a file with hard links. */
    writeFileSync(path: string, data: ForgeWriteData): void;
    writeFile(path: string, data: ForgeWriteData): Promise<void>;
    appendFileSync(path: string, data: ForgeWriteData): void;
    appendFile(path: string, data: ForgeWriteData): Promise<void>;

    existsSync(path: string): boolean;
    exists(path: string): Promise<boolean>;

    /** Follows links. */
    statSync(path: string): ForgeStats;
    stat(path: string): Promise<ForgeStats>;
    /** Describes a link itself rather than what it points to. */
    lstatSync(path: string): ForgeStats;
    lstat(path: string): Promise<ForgeStats>;

    readdirSync(path: string, options: ForgeReaddirOptions & { withFileTypes: true }): ForgeDirEntry[];
    readdirSync(path: string, options?: ForgeReaddirOptions): string[];
    readdir(path: string, options: ForgeReaddirOptions & { withFileTypes: true }): Promise<ForgeDirEntry[]>;
    readdir(path: string, options?: ForgeReaddirOptions): Promise<string[]>;

    /** The real path, after links and short names are resolved. */
    realpathSync(path: string): string;
    realpath(path: string): Promise<string>;

    mkdirSync(path: string, options?: ForgeRecursiveOptions): void;
    mkdir(path: string, options?: ForgeRecursiveOptions): Promise<void>;

    /**
     * Deletes a file, an empty folder, or (with recursive) a folder and its
     * contents. Deleting a link deletes the link; a recursive delete never
     * follows one.
     */
    rmSync(path: string, options?: ForgeRecursiveOptions): void;
    rm(path: string, options?: ForgeRecursiveOptions): Promise<void>;

    /** Both paths need write access. */
    renameSync(from: string, to: string): void;
    rename(from: string, to: string): Promise<void>;

    /** `from` needs read access and `to` needs write access. */
    copyFileSync(from: string, to: string): void;
    copyFile(from: string, to: string): Promise<void>;
  }

  var fs: ForgeFs;

  // ----------------------------------------------------------- console ----

  /**
   * console writes from C++ and never runs script code while formatting:
   * getters, Proxy traps and toString methods of logged values are not
   * called. Format directives: %s %d %i %f %o %O %c %%.
   */
  interface ForgeConsole {
    log(...data: unknown[]): void;
    info(...data: unknown[]): void;
    debug(...data: unknown[]): void;
    dirxml(...data: unknown[]): void;
    /** Prints like log() (no table layout yet). */
    table(...data: unknown[]): void;
    warn(...data: unknown[]): void;
    error(...data: unknown[]): void;
    dir(item?: unknown, options?: unknown): void;
    assert(condition?: boolean, ...data: unknown[]): void;
    trace(...data: unknown[]): void;
    count(label?: string): void;
    countReset(label?: string): void;
    time(label?: string): void;
    timeLog(label?: string, ...data: unknown[]): void;
    timeEnd(label?: string): void;
    group(...data: unknown[]): void;
    groupCollapsed(...data: unknown[]): void;
    groupEnd(): void;
  }

  var console: ForgeConsole;

  // ------------------------------------------------------------ timers ----

  /**
   * Runs `callback` once after `delay` milliseconds (0 when missing,
   * negative or NaN). Extra arguments are passed to it. Returns an id for
   * clearTimeout.
   */
  function setTimeout<A extends unknown[]>(
    callback: (...args: A) => void,
    delay?: number,
    ...args: A
  ): number;
  function setInterval<A extends unknown[]>(
    callback: (...args: A) => void,
    delay?: number,
    ...args: A
  ): number;
  /** Cancels a timeout or an interval. Unknown ids are ignored. */
  function clearTimeout(id?: number): void;
  function clearInterval(id?: number): void;
  function queueMicrotask(callback: () => void): void;

  // ----------------------------------------------------------- modules ----

  /**
   * Phase 9.1: every program file is an ES module. Modules load only from
   * the program's module root (the nearest folder with forge.json, or the
   * entry's folder); no permission is needed for that, and no read grant
   * extends it.
   */
  interface ImportMeta {
    /** The module's file: URL, for example "file:///C:/app/src/main.js". */
    url: string;
    /** True in the module Forge was started with, false in every other. */
    main: boolean;
    /**
     * The URL `specifier` would load from this module, without loading it.
     * Throws a ForgeError for a specifier Forge never loads (`node:`, a
     * package name before Phase 9.2, a network URL). Only strings are
     * accepted.
     */
    resolve(specifier: string): string;
  }

  /**
   * The engine shell's print, kept for older scripts: converts each value
   * with String() (which may run its toString) and writes them on one line.
   * New code should use console.log.
   */
  function print(...values: unknown[]): void;

  // ---------------------------------------------------------------------
  // Phase 10.1: web-standard APIs (WinterTC.md). Every one is available in
  // packages too, needs no permission, and is frozen inside a package.
  // ---------------------------------------------------------------------

  /**
   * WebIDL's exception type. A real Error (it has a stack, and
   * `instanceof Error` is true); its name, message and code are read-only
   * and inherited, never own properties.
   */
  class DOMException extends Error {
    constructor(message?: string, name?: string);
    /** "Error" when no name was given. */
    readonly name: string;
    readonly message: string;
    /** The legacy code of the name (InvalidCharacterError is 5), or 0. */
    readonly code: number;
    static readonly INDEX_SIZE_ERR: 1;
    static readonly DOMSTRING_SIZE_ERR: 2;
    static readonly HIERARCHY_REQUEST_ERR: 3;
    static readonly WRONG_DOCUMENT_ERR: 4;
    static readonly INVALID_CHARACTER_ERR: 5;
    static readonly NO_DATA_ALLOWED_ERR: 6;
    static readonly NO_MODIFICATION_ALLOWED_ERR: 7;
    static readonly NOT_FOUND_ERR: 8;
    static readonly NOT_SUPPORTED_ERR: 9;
    static readonly INUSE_ATTRIBUTE_ERR: 10;
    static readonly INVALID_STATE_ERR: 11;
    static readonly SYNTAX_ERR: 12;
    static readonly INVALID_MODIFICATION_ERR: 13;
    static readonly NAMESPACE_ERR: 14;
    static readonly INVALID_ACCESS_ERR: 15;
    static readonly VALIDATION_ERR: 16;
    static readonly TYPE_MISMATCH_ERR: 17;
    static readonly SECURITY_ERR: 18;
    static readonly NETWORK_ERR: 19;
    static readonly ABORT_ERR: 20;
    static readonly URL_MISMATCH_ERR: 21;
    static readonly QUOTA_EXCEEDED_ERR: 22;
    static readonly TIMEOUT_ERR: 23;
    static readonly INVALID_NODE_TYPE_ERR: 24;
    static readonly DATA_CLONE_ERR: 25;
    readonly INDEX_SIZE_ERR: 1;
    readonly DOMSTRING_SIZE_ERR: 2;
    readonly HIERARCHY_REQUEST_ERR: 3;
    readonly WRONG_DOCUMENT_ERR: 4;
    readonly INVALID_CHARACTER_ERR: 5;
    readonly NO_DATA_ALLOWED_ERR: 6;
    readonly NO_MODIFICATION_ALLOWED_ERR: 7;
    readonly NOT_FOUND_ERR: 8;
    readonly NOT_SUPPORTED_ERR: 9;
    readonly INUSE_ATTRIBUTE_ERR: 10;
    readonly INVALID_STATE_ERR: 11;
    readonly SYNTAX_ERR: 12;
    readonly INVALID_MODIFICATION_ERR: 13;
    readonly NAMESPACE_ERR: 14;
    readonly INVALID_ACCESS_ERR: 15;
    readonly VALIDATION_ERR: 16;
    readonly TYPE_MISMATCH_ERR: 17;
    readonly SECURITY_ERR: 18;
    readonly NETWORK_ERR: 19;
    readonly ABORT_ERR: 20;
    readonly URL_MISMATCH_ERR: 21;
    readonly QUOTA_EXCEEDED_ERR: 22;
    readonly TIMEOUT_ERR: 23;
    readonly INVALID_NODE_TYPE_ERR: 24;
    readonly DATA_CLONE_ERR: 25;
  }

  interface TextEncoderEncodeIntoResult {
    /** UTF-16 code units of the source that were encoded. */
    read: number;
    /** Bytes written to the destination. */
    written: number;
  }

  /** Encodes strings as UTF-8. Lone surrogates become U+FFFD. */
  class TextEncoder {
    constructor();
    readonly encoding: "utf-8";
    encode(input?: string): Uint8Array;
    /** Encodes as many whole characters as fit in `destination`. */
    encodeInto(source: string, destination: Uint8Array): TextEncoderEncodeIntoResult;
  }

  interface TextDecoderOptions {
    /** Throw a TypeError on invalid input instead of inserting U+FFFD. */
    fatal?: boolean;
    /** Keep a leading byte-order mark instead of removing it. */
    ignoreBOM?: boolean;
  }

  interface TextDecodeOptions {
    /** More input follows: keep an incomplete character for the next call. */
    stream?: boolean;
  }

  /**
   * Decodes bytes as text. Supports UTF-8, UTF-16LE, UTF-16BE, every
   * single-byte encoding of the Encoding Standard (windows-1252, the
   * ISO-8859 family, KOI8, ...) and x-user-defined, under all their labels.
   * The CJK multi-byte encodings throw a RangeError for now.
   */
  class TextDecoder {
    constructor(label?: string, options?: TextDecoderOptions);
    /** The encoding's name in lower case, for example "utf-8". */
    readonly encoding: string;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    decode(input?: ArrayBuffer | ArrayBufferView, options?: TextDecodeOptions): string;
  }

  /**
   * Decodes base64 (ASCII whitespace ignored, padding optional) to a string
   * of one character per byte. Throws a DOMException named
   * "InvalidCharacterError" for anything else.
   */
  function atob(data: string): string;

  /**
   * Encodes a string of characters U+0000 to U+00FF as base64. Throws a
   * DOMException named "InvalidCharacterError" for any other character.
   */
  function btoa(data: string): string;
  // ---------------------------------------------------------------------
  // Phase 10.2: events (WinterTC.md). The global object is an EventTarget.
  // ---------------------------------------------------------------------

  interface EventInit {
    bubbles?: boolean;
    cancelable?: boolean;
    composed?: boolean;
  }

  class Event {
    constructor(type: string, eventInitDict?: EventInit);
    readonly type: string;
    readonly target: EventTarget | null;
    /** Legacy alias of target. */
    readonly srcElement: EventTarget | null;
    readonly currentTarget: EventTarget | null;
    /** [target] while the event is dispatched, [] otherwise. */
    composedPath(): EventTarget[];
    readonly eventPhase: number;
    static readonly NONE: 0;
    static readonly CAPTURING_PHASE: 1;
    static readonly AT_TARGET: 2;
    static readonly BUBBLING_PHASE: 3;
    readonly NONE: 0;
    readonly CAPTURING_PHASE: 1;
    readonly AT_TARGET: 2;
    readonly BUBBLING_PHASE: 3;
    stopPropagation(): void;
    /** Legacy: true after stopPropagation(); setting it to true stops propagation. */
    cancelBubble: boolean;
    stopImmediatePropagation(): void;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    /** Legacy: false once the event is cancelled; setting false cancels it. */
    returnValue: boolean;
    preventDefault(): void;
    readonly defaultPrevented: boolean;
    readonly composed: boolean;
    /** True only for events Forge itself dispatches. */
    readonly isTrusted: boolean;
    /** Milliseconds since Forge started, in steps of 0.1 ms. */
    readonly timeStamp: number;
    /** Legacy. */
    initEvent(type: string, bubbles?: boolean, cancelable?: boolean): void;
  }

  interface CustomEventInit<T = any> extends EventInit {
    detail?: T;
  }

  class CustomEvent<T = any> extends Event {
    constructor(type: string, eventInitDict?: CustomEventInit<T>);
    readonly detail: T;
    /** Legacy. */
    initCustomEvent(type: string, bubbles?: boolean, cancelable?: boolean, detail?: T): void;
  }

  interface ErrorEventInit extends EventInit {
    message?: string;
    filename?: string;
    lineno?: number;
    colno?: number;
    error?: any;
  }

  class ErrorEvent extends Event {
    constructor(type: string, eventInitDict?: ErrorEventInit);
    readonly message: string;
    readonly filename: string;
    readonly lineno: number;
    readonly colno: number;
    readonly error: any;
  }

  interface PromiseRejectionEventInit extends EventInit {
    promise: object;
    reason?: any;
  }

  class PromiseRejectionEvent extends Event {
    constructor(type: string, eventInitDict: PromiseRejectionEventInit);
    readonly promise: object;
    readonly reason: any;
  }

  interface EventListener {
    (evt: Event): void;
  }

  interface EventListenerObject {
    handleEvent(object: Event): void;
  }

  type EventListenerOrEventListenerObject = EventListener | EventListenerObject;

  interface EventListenerOptions {
    capture?: boolean;
  }

  interface AddEventListenerOptions extends EventListenerOptions {
    once?: boolean;
    /** A passive listener's preventDefault() does nothing. */
    passive?: boolean;
    /** Aborting it removes the listener; an aborted one adds nothing. */
    signal?: AbortSignal;
  }

  class EventTarget {
    constructor();
    addEventListener(type: string, callback: EventListenerOrEventListenerObject | null,
                     options?: AddEventListenerOptions | boolean): void;
    removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null,
                        options?: EventListenerOptions | boolean): void;
    /** False if a listener cancelled the event. */
    dispatchEvent(event: Event): boolean;
  }

  interface AbortSignalEventMap {
    abort: Event;
  }

  /**
   * Made by AbortController and the static methods; `new AbortSignal()` is
   * a TypeError. A signal of another package works here too.
   */
  class AbortSignal extends EventTarget {
    private constructor();
    /** An already aborted signal (reason: an "AbortError" DOMException by default). */
    static abort(reason?: any): AbortSignal;
    /**
     * Aborts with a "TimeoutError" DOMException after `milliseconds` (an
     * integer from 0 to 2^53 - 1). Its timer does not keep the program
     * running.
     */
    static timeout(milliseconds: number): AbortSignal;
    /** Aborts as soon as any of `signals` does, with that signal's reason. */
    static any(signals: Iterable<AbortSignal>): AbortSignal;
    readonly aborted: boolean;
    readonly reason: any;
    /** Throws `reason` if aborted. */
    throwIfAborted(): void;
    onabort: ((this: AbortSignal, event: Event) => any) | null;
    addEventListener<K extends keyof AbortSignalEventMap>(
      type: K, listener: (this: AbortSignal, event: AbortSignalEventMap[K]) => any,
      options?: AddEventListenerOptions | boolean): void;
    addEventListener(type: string, callback: EventListenerOrEventListenerObject | null,
                     options?: AddEventListenerOptions | boolean): void;
  }

  class AbortController {
    constructor();
    readonly signal: AbortSignal;
    /** Aborts `signal` (reason: an "AbortError" DOMException by default). */
    abort(reason?: any): void;
  }

  interface StructuredSerializeOptions {
    /** Objects to move rather than copy: ArrayBuffers and MessagePorts (of this package). */
    transfer?: Iterable<object>;
  }

  /**
   * A deep copy by the HTML structured clone algorithm. Functions, symbols
   * and web API objects (Event, AbortSignal, ...) cannot be cloned
   * (DataCloneError); transferred objects are detached.
   */
  function structuredClone<T = any>(value: T, options?: StructuredSerializeOptions): T;

  interface MessageEventInit<T = any> extends EventInit {
    data?: T;
    origin?: string;
    lastEventId?: string;
    source?: MessagePort | null;
    ports?: Iterable<MessagePort>;
  }

  class MessageEvent<T = any> extends Event {
    constructor(type: string, eventInitDict?: MessageEventInit<T>);
    readonly data: T;
    readonly origin: string;
    readonly lastEventId: string;
    readonly source: MessagePort | null;
    /** Frozen. */
    readonly ports: ReadonlyArray<MessagePort>;
    initMessageEvent(type: string, bubbles?: boolean, cancelable?: boolean, data?: any,
                     origin?: string, lastEventId?: string, source?: MessagePort | null,
                     ports?: Iterable<MessagePort>): void;
  }

  interface MessagePortEventMap {
    message: MessageEvent;
    messageerror: MessageEvent;
  }

  /**
   * One end of a MessageChannel. Messages are structured clones, each
   * delivered as a task of its own once the port is started (start(), or
   * setting onmessage). A port waiting for messages does not keep the
   * program running.
   */
  class MessagePort extends EventTarget {
    private constructor();
    postMessage(message: any, transfer: Iterable<object>): void;
    postMessage(message: any, options?: StructuredSerializeOptions): void;
    start(): void;
    close(): void;
    onmessage: ((this: MessagePort, event: MessageEvent) => any) | null;
    onmessageerror: ((this: MessagePort, event: MessageEvent) => any) | null;
    addEventListener<K extends keyof MessagePortEventMap>(
      type: K, listener: (this: MessagePort, event: MessagePortEventMap[K]) => any,
      options?: AddEventListenerOptions | boolean): void;
    addEventListener(type: string, callback: EventListenerOrEventListenerObject | null,
                     options?: AddEventListenerOptions | boolean): void;
  }

  class MessageChannel {
    constructor();
    readonly port1: MessagePort;
    readonly port2: MessagePort;
  }

  /**
   * A URL, parsed by the WHATWG URL Standard (Phase 10.5). The constructor
   * throws a TypeError for a string that is not a valid URL; URL.parse()
   * returns null instead. Hosts are internationalized (UTS #46) with the
   * Unicode version of the engine.
   */
  class URL {
    constructor(url: string, base?: string | URL);
    static createObjectURL(blob: Blob): string;
    static revokeObjectURL(url: string): void;
    static parse(url: string, base?: string | URL): URL | null;
    static canParse(url: string, base?: string | URL): boolean;
    href: string;
    readonly origin: string;
    protocol: string;
    username: string;
    password: string;
    host: string;
    hostname: string;
    port: string;
    pathname: string;
    search: string;
    /** The same object every time; changing it changes `search`. */
    readonly searchParams: URLSearchParams;
    hash: string;
    toJSON(): string;
    toString(): string;
  }

  interface URLPatternInit {
    protocol?: string;
    username?: string;
    password?: string;
    hostname?: string;
    port?: string;
    pathname?: string;
    search?: string;
    hash?: string;
    baseURL?: string;
  }

  interface URLPatternOptions {
    ignoreCase?: boolean;
  }

  interface URLPatternComponentResult {
    input: string;
    groups: Record<string, string | undefined>;
  }

  interface URLPatternResult {
    inputs: Array<string | URLPatternInit>;
    protocol: URLPatternComponentResult;
    username: URLPatternComponentResult;
    password: URLPatternComponentResult;
    hostname: URLPatternComponentResult;
    port: URLPatternComponentResult;
    pathname: URLPatternComponentResult;
    search: URLPatternComponentResult;
    hash: URLPatternComponentResult;
  }

  /**
   * A pattern over URLs, by the URL Pattern Standard (Phase 10.5.2): fixed
   * text, named groups (`:id`), wildcards (`*`), regular expression groups
   * (`(\\d+)`) and modifiers, per component. Patterns compile to the
   * engine's own regular expressions.
   */
  class URLPattern {
    constructor(input: string | URLPatternInit, baseURL: string, options?: URLPatternOptions);
    constructor(input?: string | URLPatternInit, options?: URLPatternOptions);
    test(input?: string | URLPatternInit, baseURL?: string): boolean;
    exec(input?: string | URLPatternInit, baseURL?: string): URLPatternResult | null;
    readonly protocol: string;
    readonly username: string;
    readonly password: string;
    readonly hostname: string;
    readonly port: string;
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
    readonly hasRegExpGroups: boolean;
  }

  /** application/x-www-form-urlencoded name-value pairs (Phase 10.5). */
  class URLSearchParams {
    constructor(init?: Iterable<readonly [string, string] | readonly string[]> | Record<string, string> | string | URLSearchParams | FormData);
    readonly size: number;
    append(name: string, value: string): void;
    delete(name: string, value?: string): void;
    get(name: string): string | null;
    getAll(name: string): string[];
    has(name: string, value?: string): boolean;
    set(name: string, value: string): void;
    /** A stable sort by name, in UTF-16 code units. */
    sort(): void;
    forEach(callback: (value: string, key: string, parent: URLSearchParams) => void, thisArg?: any): void;
    entries(): IterableIterator<[string, string]>;
    keys(): IterableIterator<string>;
    values(): IterableIterator<string>;
    [Symbol.iterator](): IterableIterator<[string, string]>;
    toString(): string;
  }

  /**
   * A DOMException for an exceeded quota (WebIDL, Phase 10.6): its name is
   * "QuotaExceededError" and its code 22. `quota` and `requested` may be
   * null (crypto.getRandomValues() leaves both null).
   */
  class QuotaExceededError extends DOMException {
    constructor(message?: string, options?: { quota?: number; requested?: number });
    readonly quota: number | null;
    readonly requested: number | null;
  }

  /** An entry of the performance timeline (Phase 10.6). */
  class PerformanceEntry {
    readonly name: string;
    /** "mark" or "measure": Forge records user timing entries only. */
    readonly entryType: string;
    /** Milliseconds since the time origin. */
    readonly startTime: number;
    readonly duration: number;
    toJSON(): { name: string; entryType: string; startTime: number; duration: number };
  }

  interface PerformanceMarkOptions {
    /** Copied with structuredClone; null when not given. */
    detail?: any;
    startTime?: number;
  }

  interface PerformanceMeasureOptions {
    detail?: any;
    start?: string | number;
    duration?: number;
    end?: string | number;
  }

  class PerformanceMark extends PerformanceEntry {
    /** Makes a mark without adding it to the timeline. */
    constructor(markName: string, markOptions?: PerformanceMarkOptions);
    readonly detail: any;
  }

  class PerformanceMeasure extends PerformanceEntry {
    readonly detail: any;
  }

  /**
   * High Resolution Time and User Timing (Phase 10.6). `now()` is
   * monotonic, in milliseconds since the program started, in steps of
   * 0.1 ms. Each realm (the program, each package compartment) has its own
   * timeline.
   */
  class Performance extends EventTarget {
    now(): number;
    /** The program's start, in milliseconds since the Unix epoch. */
    readonly timeOrigin: number;
    toJSON(): { timeOrigin: number };
    mark(markName: string, markOptions?: PerformanceMarkOptions): PerformanceMark;
    clearMarks(markName?: string): void;
    /**
     * A mark name never names a Navigation Timing attribute in Forge (its
     * global is not a window): "navigationStart" and the others throw.
     */
    measure(measureName: string, startOrMeasureOptions?: string | PerformanceMeasureOptions,
            endMark?: string): PerformanceMeasure;
    clearMeasures(measureName?: string): void;
    getEntries(): PerformanceEntry[];
    getEntriesByType(type: string): PerformanceEntry[];
    getEntriesByName(name: string, type?: string): PerformanceEntry[];
  }

  class PerformanceObserverEntryList {
    getEntries(): PerformanceEntry[];
    getEntriesByType(type: string): PerformanceEntry[];
    getEntriesByName(name: string, type?: string): PerformanceEntry[];
  }

  interface PerformanceObserverInit {
    entryTypes?: string[];
    type?: string;
    buffered?: boolean;
  }

  class PerformanceObserver {
    constructor(callback: (entries: PerformanceObserverEntryList, observer: PerformanceObserver,
                           options?: { droppedEntriesCount?: number }) => void);
    observe(options: PerformanceObserverInit): void;
    disconnect(): void;
    takeRecords(): PerformanceEntry[];
    /** ["mark", "measure"]. */
    static readonly supportedEntryTypes: readonly string[];
  }

  /** [Replaceable]: assigning to `performance` replaces the property. */
  var performance: Performance;

  type ForgeBufferSource = ArrayBuffer | ArrayBufferView;
  type ForgeIntegerArray = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array |
    Int32Array | Uint32Array | BigInt64Array | BigUint64Array;

  interface QueuingStrategy<T = unknown> {
    highWaterMark?: number;
    size?: (chunk: T) => number;
  }

  class CountQueuingStrategy {
    constructor(init: { highWaterMark: number });
    readonly highWaterMark: number;
    readonly size: () => number;
  }

  class ByteLengthQueuingStrategy {
    constructor(init: { highWaterMark: number });
    readonly highWaterMark: number;
    readonly size: (chunk: { byteLength: number }) => number;
  }

  interface UnderlyingSource<T = unknown> {
    type?: undefined;
    start?(controller: ReadableStreamDefaultController<T>): void | PromiseLike<void>;
    pull?(controller: ReadableStreamDefaultController<T>): void | PromiseLike<void>;
    cancel?(reason?: unknown): void | PromiseLike<void>;
  }

  interface UnderlyingDefaultSource<T = unknown> extends UnderlyingSource<T> {}

  interface UnderlyingByteSource {
    type: "bytes";
    autoAllocateChunkSize?: number;
    start?(controller: ReadableByteStreamController): void | PromiseLike<void>;
    pull?(controller: ReadableByteStreamController): void | PromiseLike<void>;
    cancel?(reason?: unknown): void | PromiseLike<void>;
  }

  class ReadableStreamDefaultController<T = unknown> {
    private constructor();
    readonly desiredSize: number | null;
    close(): void;
    enqueue(chunk?: T): void;
    error(reason?: unknown): void;
  }

  class ReadableByteStreamController {
    private constructor();
    readonly byobRequest: ReadableStreamBYOBRequest | null;
    readonly desiredSize: number | null;
    close(): void;
    enqueue(chunk: ArrayBufferView): void;
    error(reason?: unknown): void;
  }

  class ReadableStreamBYOBRequest {
    private constructor();
    readonly view: Uint8Array | null;
    respond(bytesWritten: number): void;
    respondWithNewView(view: ArrayBufferView): void;
  }

  type ReadableStreamReadResult<T> = { done: false; value: T } | { done: true; value: undefined };

  type ReadableStreamBYOBReadResult<T extends ArrayBufferView> =
    | { done: false; value: T }
    | { done: true; value: T | undefined };

  interface ReadableStreamBYOBReaderReadOptions {
    /** Minimum number of elements to read, or bytes for a DataView. Defaults to 1. */
    min?: number;
  }

  class ReadableStreamDefaultReader<T = unknown> {
    constructor(stream: ReadableStream<T>);
    readonly closed: Promise<void>;
    read(): Promise<ReadableStreamReadResult<T>>;
    releaseLock(): void;
    cancel(reason?: unknown): Promise<void>;
  }

  class ReadableStreamBYOBReader {
    constructor(stream: ReadableStream<Uint8Array>);
    readonly closed: Promise<void>;
    read<T extends ArrayBufferView>(
      view: T, options?: ReadableStreamBYOBReaderReadOptions
    ): Promise<ReadableStreamBYOBReadResult<T>>;
    releaseLock(): void;
    cancel(reason?: unknown): Promise<void>;
  }

  interface StreamPipeOptions {
    preventAbort?: boolean;
    preventCancel?: boolean;
    preventClose?: boolean;
    signal?: AbortSignal;
  }

  interface ReadableWritablePair<R, W> {
    readonly readable: ReadableStream<R>;
    readonly writable: WritableStream<W>;
  }

  interface ReadableStream<T = unknown> {
    readonly locked: boolean;
    cancel(reason?: unknown): Promise<void>;
    getReader(options: { mode: "byob" }): ReadableStreamBYOBReader;
    getReader(options?: { mode?: undefined }): ReadableStreamDefaultReader<T>;
    tee(): [ReadableStream<T>, ReadableStream<T>];
    pipeTo(destination: WritableStream<T>, options?: StreamPipeOptions): Promise<void>;
    pipeThrough<R>(transform: ReadableWritablePair<R, T>, options?: StreamPipeOptions): ReadableStream<R>;
    values(options?: { preventCancel?: boolean }): AsyncIterableIterator<T>;
    [Symbol.asyncIterator](): AsyncIterableIterator<T>;
  }

  var ReadableStream: {
    readonly prototype: ReadableStream<unknown>;
    new<T extends Uint8Array = Uint8Array>(
      source: UnderlyingByteSource,
      strategy?: { highWaterMark?: number; size?: never }
    ): ReadableStream<Uint8Array>;
    new<T = unknown>(
      source?: UnderlyingDefaultSource<T>, strategy?: QueuingStrategy<T>
    ): ReadableStream<T>;
    from<T>(iterable: Iterable<T | PromiseLike<T>> | AsyncIterable<T>): ReadableStream<T>;
  };

  interface UnderlyingSink<T> {
    start?(controller: WritableStreamDefaultController): void | PromiseLike<void>;
    write?(chunk: T, controller: WritableStreamDefaultController): void | PromiseLike<void>;
    close?(): void | PromiseLike<void>;
    abort?(reason?: unknown): void | PromiseLike<void>;
  }

  class WritableStreamDefaultController {
    private constructor();
    readonly signal: AbortSignal;
    error(reason?: unknown): void;
  }

  class WritableStreamDefaultWriter<T = unknown> {
    constructor(stream: WritableStream<T>);
    readonly closed: Promise<void>;
    readonly ready: Promise<void>;
    readonly desiredSize: number | null;
    write(chunk: T): Promise<void>;
    close(): Promise<void>;
    abort(reason?: unknown): Promise<void>;
    releaseLock(): void;
  }

  class WritableStream<T = unknown> {
    constructor(sink?: UnderlyingSink<T>, strategy?: QueuingStrategy<T>);
    readonly locked: boolean;
    getWriter(): WritableStreamDefaultWriter<T>;
    close(): Promise<void>;
    abort(reason?: unknown): Promise<void>;
  }

  interface Transformer<I, O> {
    start?(controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
    transform?(chunk: I, controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
    flush?(controller: TransformStreamDefaultController<O>): void | PromiseLike<void>;
    cancel?(reason?: unknown): void | PromiseLike<void>;
  }

  class TransformStreamDefaultController<O = unknown> {
    private constructor();
    readonly desiredSize: number | null;
    enqueue(chunk?: O): void;
    error(reason?: unknown): void;
    terminate(): void;
  }

  class TransformStream<I = unknown, O = I> {
    constructor(transformer?: Transformer<I, O>, writableStrategy?: QueuingStrategy<I>,
                readableStrategy?: QueuingStrategy<O>);
    readonly readable: ReadableStream<O>;
    readonly writable: WritableStream<I>;
  }

  type CompressionFormat = "deflate" | "deflate-raw" | "gzip";

  class CompressionStream {
    constructor(format: CompressionFormat);
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<ForgeBufferSource>;
  }

  class DecompressionStream {
    constructor(format: CompressionFormat);
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<ForgeBufferSource>;
  }

  class TextEncoderStream {
    constructor();
    readonly encoding: "utf-8";
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<string>;
  }

  class TextDecoderStream {
    constructor(label?: string, options?: TextDecoderOptions);
    readonly encoding: string;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    readonly readable: ReadableStream<string>;
    readonly writable: WritableStream<ForgeBufferSource>;
  }

  type BlobPart = ForgeBufferSource | Blob | string;
  type EndingType = "transparent" | "native";

  interface BlobPropertyBag {
    type?: string;
    endings?: EndingType;
  }

  /** An immutable sequence of bytes (Phase 10.7). */
  class Blob {
    constructor(blobParts?: Iterable<BlobPart>, options?: BlobPropertyBag);
    /** The number of bytes. */
    readonly size: number;
    /** The MIME type in lower case, or an empty string. */
    readonly type: string;
    slice(start?: number, end?: number, contentType?: string): Blob;
    /** Decodes the bytes as UTF-8. */
    text(): Promise<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array>;
    stream(): ReadableStream<Uint8Array>;
  }

  interface FilePropertyBag extends BlobPropertyBag {
    /** Milliseconds since the Unix epoch. Defaults to the current time. */
    lastModified?: number;
  }

  /** A Blob with a file name and a last modification time (Phase 10.7). */
  class File extends Blob {
    constructor(fileBits: Iterable<BlobPart>, fileName: string, options?: FilePropertyBag);
    readonly name: string;
    /** Milliseconds since the Unix epoch. */
    readonly lastModified: number;
  }

  /** Standalone Fetch headers with case-insensitive names and sorted iteration. */
  type HeadersInit = Iterable<readonly [string, string] | readonly string[]> | Record<string, string>;
  class Headers {
    constructor(init?: HeadersInit);
    append(name: string, value: string): void;
    delete(name: string): void;
    get(name: string): string | null;
    getSetCookie(): string[];
    has(name: string): boolean;
    set(name: string, value: string): void;
    forEach(callback: (value: string, name: string, parent: Headers) => void, thisArg?: any): void;
    entries(): IterableIterator<[string, string]>;
    keys(): IterableIterator<string>;
    values(): IterableIterator<string>;
    [Symbol.iterator](): IterableIterator<[string, string]>;
  }

  type BodyInit = Blob | FormData | ForgeBufferSource | URLSearchParams | ReadableStream<Uint8Array> | string;
  type RequestMode = "cors" | "no-cors" | "same-origin";
  type RequestCredentials = "omit" | "same-origin" | "include";
  type RequestCache = "default" | "no-store" | "reload" | "no-cache" | "force-cache" | "only-if-cached";
  type RequestRedirect = "follow" | "error" | "manual";
  type ReferrerPolicy = "" | "no-referrer" | "no-referrer-when-downgrade" | "same-origin" |
    "origin" | "strict-origin" | "origin-when-cross-origin" | "strict-origin-when-cross-origin" | "unsafe-url";
  interface RequestInit {
    method?: string;
    headers?: HeadersInit;
    body?: BodyInit | null;
    mode?: RequestMode;
    credentials?: RequestCredentials;
    cache?: RequestCache;
    redirect?: RequestRedirect;
    referrer?: string;
    referrerPolicy?: ReferrerPolicy;
    integrity?: string;
    keepalive?: boolean;
    signal?: AbortSignal | null;
    duplex?: "half";
  }

  /** An in-memory request. Constructing it does not start network I/O. */
  class Request {
    constructor(input: string | URL | Request, init?: RequestInit);
    readonly method: string;
    readonly url: string;
    readonly headers: Headers;
    readonly destination: "";
    readonly referrer: string;
    readonly referrerPolicy: ReferrerPolicy;
    readonly mode: RequestMode;
    readonly credentials: RequestCredentials;
    readonly cache: RequestCache;
    readonly redirect: RequestRedirect;
    readonly integrity: string;
    readonly keepalive: boolean;
    readonly signal: AbortSignal;
    readonly duplex: "half";
    readonly body: ReadableStream<Uint8Array> | null;
    readonly bodyUsed: boolean;
    clone(): Request;
    arrayBuffer(): Promise<ArrayBuffer>;
    blob(): Promise<Blob>;
    bytes(): Promise<Uint8Array>;
    formData(): Promise<FormData>;
    json(): Promise<unknown>;
    text(): Promise<string>;
  }

  interface ResponseInit {
    headers?: HeadersInit;
    status?: number;
    statusText?: string;
  }

  /** In-memory response. formData() accepts URL-encoded and multipart bodies. */
  class Response {
    constructor(body?: BodyInit | null, init?: ResponseInit);
    static error(): Response;
    static redirect(url: string | URL, status?: number): Response;
    static json(data: unknown, init?: ResponseInit): Response;
    readonly type: "default" | "error";
    readonly url: string;
    readonly redirected: boolean;
    readonly status: number;
    readonly ok: boolean;
    readonly statusText: string;
    readonly headers: Headers;
    readonly body: ReadableStream<Uint8Array> | null;
    readonly bodyUsed: boolean;
    clone(): Response;
    arrayBuffer(): Promise<ArrayBuffer>;
    blob(): Promise<Blob>;
    bytes(): Promise<Uint8Array>;
    formData(): Promise<FormData>;
    json(): Promise<unknown>;
    text(): Promise<string>;
  }

  type FormDataEntryValue = File | string;

  /** An ordered list of name-value pairs. Names may repeat (Phase 10.7). */
  class FormData {
    constructor();
    append(name: string, value: string | Blob): void;
    append(name: string, value: Blob, filename?: string): void;
    delete(name: string): void;
    get(name: string): FormDataEntryValue | null;
    getAll(name: string): FormDataEntryValue[];
    has(name: string): boolean;
    set(name: string, value: string | Blob): void;
    set(name: string, value: Blob, filename?: string): void;
    forEach(callback: (value: FormDataEntryValue, key: string, parent: FormData) => void,
            thisArg?: any): void;
    entries(): IterableIterator<[string, FormDataEntryValue]>;
    keys(): IterableIterator<string>;
    values(): IterableIterator<FormDataEntryValue>;
    [Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]>;
  }

  /** A Web Crypto key. Raw and JWK HMAC and AES keys are supported on Windows. */
  class CryptoKey {
    private constructor();
    readonly type: "secret" | "private" | "public";
    readonly extractable: boolean;
    readonly algorithm: object;
    readonly usages: readonly string[];
  }

  /**
   * The Web Cryptography API's SubtleCrypto (Phase 10.6): `digest` with
   * SHA-1, SHA-256, SHA-384 and SHA-512, plus HMAC generation, raw/JWK import, export, sign
   * and verify, AES-GCM, AES-CBC, AES-CTR, AES-KW, HKDF and PBKDF2 on Windows. The remaining operations reject with a
   * NotSupportedError for unsupported algorithms.
   */
  class SubtleCrypto {
    digest(algorithm: string | { name: string }, data: ForgeBufferSource): Promise<ArrayBuffer>;
    encrypt(algorithm: string | object, key: CryptoKey, data: ForgeBufferSource): Promise<ArrayBuffer>;
    decrypt(algorithm: string | object, key: CryptoKey, data: ForgeBufferSource): Promise<ArrayBuffer>;
    sign(algorithm: string | object, key: CryptoKey, data: ForgeBufferSource): Promise<ArrayBuffer>;
    verify(algorithm: string | object, key: CryptoKey, signature: ForgeBufferSource,
           data: ForgeBufferSource): Promise<boolean>;
    generateKey(algorithm: string | object, extractable: boolean, keyUsages: readonly string[]): Promise<CryptoKey>;
    deriveKey(algorithm: string | object, baseKey: CryptoKey, derivedKeyType: string | object,
              extractable: boolean, keyUsages: readonly string[]): Promise<CryptoKey>;
    deriveBits(algorithm: string | object, baseKey: CryptoKey, length?: number | null): Promise<ArrayBuffer>;
    importKey(format: string, keyData: ForgeBufferSource | object, algorithm: string | object,
              extractable: boolean, keyUsages: readonly string[]): Promise<CryptoKey>;
    exportKey(format: "jwk", key: CryptoKey): Promise<{
      kty: "oct"; alg: string; k: string; ext: boolean; key_ops: string[];
    }>;
    exportKey(format: "raw", key: CryptoKey): Promise<ArrayBuffer>;
    exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer | object>;
    wrapKey(format: string, key: CryptoKey, wrappingKey: CryptoKey,
            wrapAlgorithm: string | object): Promise<ArrayBuffer>;
    unwrapKey(format: string, wrappedKey: ForgeBufferSource, unwrappingKey: CryptoKey,
              unwrapAlgorithm: string | object, unwrappedKeyAlgorithm: string | object,
              extractable: boolean, keyUsages: readonly string[]): Promise<CryptoKey>;
  }

  /** Random values from the operating system's generator (Phase 10.6). */
  class Crypto {
    readonly subtle: SubtleCrypto;
    /** Fills an integer typed array (at most 65536 bytes) and returns it. */
    getRandomValues<T extends ForgeIntegerArray>(array: T): T;
    /** A random (version 4) UUID, lowercase. */
    randomUUID(): `${string}-${string}-${string}-${string}-${string}`;
  }

  /** Read-only. */
  const crypto: Crypto;

  /**
   * The global object's events. "error" (an uncaught exception) and
   * "unhandledrejection" are cancellable: a listener that cancels one keeps
   * the program running. Inside a package these never fire: only the
   * program handles uncaught errors.
   */
  interface ForgeGlobalEventMap {
    error: ErrorEvent;
    unhandledrejection: PromiseRejectionEvent;
    rejectionhandled: PromiseRejectionEvent;
  }

  function addEventListener<K extends keyof ForgeGlobalEventMap>(
    type: K, listener: (event: ForgeGlobalEventMap[K]) => any,
    options?: AddEventListenerOptions | boolean): void;
  function addEventListener(type: string, listener: EventListenerOrEventListenerObject | null,
                            options?: AddEventListenerOptions | boolean): void;
  function removeEventListener<K extends keyof ForgeGlobalEventMap>(
    type: K, listener: (event: ForgeGlobalEventMap[K]) => any,
    options?: EventListenerOptions | boolean): void;
  function removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null,
                               options?: EventListenerOptions | boolean): void;
  function dispatchEvent(event: Event): boolean;

  /** Reports `e` as an uncaught exception would be (an "error" event first), without throwing. */
  function reportError(e: any): void;

  /** The global object. */
  var self: typeof globalThis;

  interface ForgeNavigator {
    /** "Forge" (no version, decision D13). */
    readonly userAgent: string;
  }

  /** Frozen. */
  var navigator: ForgeNavigator;

  /** Runs for every "error" event; returning true cancels it. */
  var onerror: ((message: string | Event, source?: string, lineno?: number, colno?: number,
                 error?: any) => any) | null;
  /** Runs for every "unhandledrejection" event; returning false cancels it. */
  var onunhandledrejection: ((event: PromiseRejectionEvent) => any) | null;
  var onrejectionhandled: ((event: PromiseRejectionEvent) => any) | null;
}
