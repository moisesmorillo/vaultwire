/**
 * The closed shapes of failure names, the names that are public, and the names that many
 * unrelated failures share. A name that {@link isPublicFailureName} refuses, and each other text
 * of a command output, needs the check of the tracked files before recall during work sends it
 * (agent-memory spec, "Recall when needed").
 * @packageDocumentation
 */
import { constants } from "node:os";

/** Longest failure name, in characters. */
const MAX_NAME = 64;

/** System error names of this platform, and the ones of resolvers and package managers. */
const ERRNO = new Set([
	...Object.keys(constants.errno),
	..."EAI_AGAIN EAI_FAIL EAI_NODATA EAI_NONAME EBADENGINE EINTEGRITY EJSONPARSE ELIFECYCLE ELOCKVERIFY ENOTFOUND ENOTCACHED EOTP EPUBLISHCONFLICT ERESOLVE ETARGET EUNSUPPORTEDPROTOCOL EUSAGE".split(
		" ",
	),
]);

/** `ERR_*` codes. Each part starts with a letter and has at most two digits. */
const ERR_CODE = /^ERR(?:_[A-Z]+\d{0,2}[A-Z]*)+$/;

/** SQLite result codes: the primary and the extended codes of the SQLite manual. */
const SQLITE_CODE = new RegExp(
	`^SQLITE_(?:${[
		"ABORT(?:_ROLLBACK)?",
		"AUTH(?:_USER)?",
		"BUSY(?:_(?:RECOVERY|SNAPSHOT|TIMEOUT))?",
		"CANTOPEN(?:_(?:CONVPATH|DIRTYWAL|FULLPATH|ISDIR|NOTEMPDIR|SYMLINK))?",
		"CONSTRAINT(?:_(?:CHECK|COMMITHOOK|DATATYPE|FOREIGNKEY|FUNCTION|NOTNULL|PINNED|PRIMARYKEY|ROWID|TRIGGER|UNIQUE|VTAB))?",
		"CORRUPT(?:_(?:INDEX|SEQUENCE|VTAB))?",
		"ERROR(?:_(?:MISSING_COLLSEQ|RETRY|SNAPSHOT))?",
		"IOERR(?:_(?:ACCESS|AUTH|BEGIN_ATOMIC|BLOCKED|CHECKRESERVEDLOCK|CLOSE|COMMIT_ATOMIC|CONVPATH|CORRUPTFS|DATA|DELETE|DELETE_NOENT|DIR_CLOSE|DIR_FSYNC|FSTAT|FSYNC|GETTEMPPATH|LOCK|MMAP|NOMEM|RDLOCK|READ|ROLLBACK_ATOMIC|SEEK|SHMLOCK|SHMMAP|SHMOPEN|SHMSIZE|SHORT_READ|TRUNCATE|UNLOCK|VNODE|WRITE))?",
		"LOCKED(?:_(?:SHAREDCACHE|VTAB))?",
		"READONLY(?:_(?:CANTINIT|CANTLOCK|DBMOVED|DIRECTORY|RECOVERY|ROLLBACK))?",
		"EMPTY|FORMAT|FULL|INTERNAL|INTERRUPT|MISMATCH|MISUSE|NOLFS|NOMEM|NOTADB|NOTFOUND|PERM|PROTOCOL|RANGE|SCHEMA|TOOBIG",
	].join("|")})$`,
);

/** Other public codes without a shape of their own. */
const OTHER_CODES = new Set(["D1_ERROR", "MODULE_NOT_FOUND"]);

/**
 * Compiler and lint codes with a known prefix: TypeScript, C#, Rust, ShellCheck, Prisma, and the
 * Python linters. One code covers each error of its kind in any file.
 */
const COMPILER_CODE =
	/^(?:TS\d{4,5}|CS\d{4}|E0\d{3}|SC\d{4}|P[1-6]0\d{2}|[EFW]\d{3}|[CEFRW]0\d{3}|(?:PLR|PLC|PLE|PLW|RUF|SIM|UP|ANN|ARG|DTZ|PTH|TRY|PERF|FURB)\d{3,4})$/;

/** Exception class: a name that ends in `Error` or `Exception`, with more before it. */
const CLASS = /^[A-Z][A-Za-z]*\d{0,2}[A-Za-z]*(?:Error|Exception)$/;

/** SQLSTATE classes of the SQL standard and PostgreSQL that start with letters. */
const SQLSTATE_CODE = /^(?:\d{2}|F0|HV|P0|XX)[0-9A-Z]{3}$/;

/** SQLSTATE codes of failures that each database program meets: connection, login, constraint. */
const COMMON_SQLSTATE = /^(?:08|23|28|42601|57014|XX000)/;

/** Codes and classes that many unrelated failures share. */
const COMMON = new Set(
	(
		"MODULE_NOT_FOUND D1_ERROR SQLITE_BUSY SQLITE_ERROR SQLITE_CONSTRAINT SQLITE_CONSTRAINT_UNIQUE SQLITE_CONSTRAINT_FOREIGNKEY SQLITE_CONSTRAINT_PRIMARYKEY SQLITE_CONSTRAINT_NOTNULL " +
		"ERR_ASSERTION ERR_BAD_REQUEST ERR_BAD_RESPONSE ERR_CANCELED ERR_CONNECTION_REFUSED ERR_MODULE_NOT_FOUND ERR_NETWORK ERR_REQUIRE_ESM ERR_TEST_FAILURE " +
		"AbortError AggregateError APIError ApiError ArgumentError ArithmeticError AssertionError AttributeError AxiosError BadRequestError BlockingIOError BrokenPipeError BufferError BuildError CalledProcessError CancelledError ChildProcessError ChunkedEncodingError ClientError CommandError CompileError ConfigError ConfigurationError ConflictError ConnectionAbortedError ConnectionError ConnectionRefusedError ConnectionResetError ConnectTimeoutError ConstraintError DataError DatabaseError DecodeError EOFError EnvironmentError ESLintError EslintError EvalError ExecaError FetchError FieldError FileExistsError FileNotFoundError FloatingPointError ForbiddenError FrozenError GraphQLError HTTPError HttpError ImportError IndentationError IndexError IntegrityError InterfaceError InternalError InternalServerError InterruptedError InvariantError IsADirectoryError JSONDecodeError JsonWebTokenError KeyError LoadError LookupError MaxRetryError MemoryError ModuleNotFoundError NameError NetworkError NewConnectionError NoMethodError NotADirectoryError NotFoundError NotImplementedError NotSupportedError OSError OperationalError OverflowError ParseError ParserError PermissionError PrismaClientInitializationError PrismaClientKnownRequestError PrismaClientUnknownRequestError PrismaClientValidationError ProcessLookupError ProgrammingError ProxyError QueryFailedError RangeError RecursionError ReferenceError RequestError RequestValidationError ResponseError RuntimeError SchemaError SecurityError SequelizeDatabaseError SequelizeValidationError ServerError SocketError SQLAlchemyError SSLError StandardError StaleElementReferenceError SyntaxError SystemError TabError TemplateSyntaxError TestingLibraryElementError TimeoutError TokenExpiredError TransformError TypeError UnauthorizedError UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError URIError URLError UsageError ValidationError ValueError WebDriverError ZeroDivisionError ZodError " +
		"ArgumentException ArgumentNullException ArgumentOutOfRangeException ArithmeticException ArrayIndexOutOfBoundsException AssertionException BeanCreationException ClassCastException ClassNotFoundException ConcurrentModificationException ConnectException DOMException DataIntegrityViolationException DbUpdateException ExecutionException FileNotFoundException FormatException HTTPException HttpException HttpRequestException IOException IllegalArgumentException IllegalStateException IndexOutOfBoundsException IndexOutOfRangeException InterruptedException InvalidCastException InvalidOperationException JsonProcessingException KeyNotFoundException LazyInitializationException MalformedURLException NoSuchElementException NoSuchFieldException NoSuchMethodException NotImplementedException NotSupportedException NullPointerException NullReferenceException NumberFormatException ParseException QueryException RuntimeException SQLException SocketException SocketTimeoutException SSLException StringIndexOutOfBoundsException TimeoutException TypeLoadException URISyntaxException UnknownHostException UnsupportedOperationException ValidationException"
	).split(" "),
);

/** `ERR_*` codes that the manuals of Node.js and pnpm list. Other ones need the check of Git. */
const PUBLIC_ERR_CODES = new Set(
	(
		"ERR_AMBIGUOUS_ARGUMENT ERR_ASSERTION ERR_BUFFER_OUT_OF_BOUNDS ERR_BUFFER_TOO_LARGE ERR_CHILD_CLOSED_BEFORE_REPLY ERR_CHILD_PROCESS_IPC_REQUIRED ERR_CHILD_PROCESS_STDIO_MAXBUFFER ERR_DLOPEN_FAILED ERR_FS_CP_DIR_TO_NON_DIR ERR_FS_CP_EEXIST ERR_FS_CP_EINVAL ERR_FS_CP_FIFO_PIPE ERR_FS_CP_NON_DIR_TO_DIR ERR_FS_CP_SOCKET ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY ERR_FS_CP_UNKNOWN ERR_FS_EISDIR ERR_FS_FILE_TOO_LARGE ERR_FS_WATCH_QUEUE_OVERFLOW ERR_HTTP2_GOAWAY_SESSION ERR_HTTP2_HEADERS_AFTER_RESPOND ERR_HTTP2_HEADERS_SENT ERR_HTTP2_INVALID_SESSION ERR_HTTP2_INVALID_STREAM ERR_HTTP2_SESSION_ERROR ERR_HTTP2_STREAM_CANCEL ERR_HTTP2_STREAM_ERROR ERR_HTTP2_STREAM_SELF_DEPENDENCY ERR_HTTP_BODY_NOT_ALLOWED ERR_HTTP_CONTENT_LENGTH_MISMATCH ERR_HTTP_HEADERS_SENT ERR_HTTP_INVALID_HEADER_VALUE ERR_HTTP_INVALID_STATUS_CODE ERR_HTTP_REQUEST_TIMEOUT ERR_HTTP_SOCKET_ASSIGNED ERR_HTTP_SOCKET_ENCODING ERR_HTTP_TRAILER_INVALID ERR_IMPORT_ATTRIBUTE_MISSING ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE ERR_IMPORT_ATTRIBUTE_UNSUPPORTED ERR_INTERNAL_ASSERTION ERR_INVALID_ADDRESS_FAMILY ERR_INVALID_ARG_TYPE ERR_INVALID_ARG_VALUE ERR_INVALID_ASYNC_ID ERR_INVALID_BUFFER_SIZE ERR_INVALID_CHAR ERR_INVALID_CURSOR_POS ERR_INVALID_FD ERR_INVALID_FD_TYPE ERR_INVALID_FILE_URL_HOST ERR_INVALID_FILE_URL_PATH ERR_INVALID_HANDLE_TYPE ERR_INVALID_HTTP_TOKEN ERR_INVALID_IP_ADDRESS ERR_INVALID_MIME_SYNTAX ERR_INVALID_MODULE_SPECIFIER ERR_INVALID_PACKAGE_CONFIG ERR_INVALID_PACKAGE_TARGET ERR_INVALID_PROTOCOL ERR_INVALID_REPL_EVAL_CONFIG ERR_INVALID_REPL_INPUT ERR_INVALID_RETURN_PROPERTY ERR_INVALID_RETURN_PROPERTY_VALUE ERR_INVALID_RETURN_VALUE ERR_INVALID_STATE ERR_INVALID_SYNC_FORK_INPUT ERR_INVALID_THIS ERR_INVALID_TUPLE ERR_INVALID_TYPESCRIPT_SYNTAX ERR_INVALID_URI ERR_INVALID_URL ERR_INVALID_URL_SCHEME ERR_IPC_CHANNEL_CLOSED ERR_IPC_DISCONNECTED ERR_IPC_ONE_PIPE ERR_IPC_SYNC_FORK ERR_METHOD_NOT_IMPLEMENTED ERR_MISSING_ARGS ERR_MISSING_OPTION ERR_MODULE_LINK_MISMATCH ERR_MODULE_NOT_FOUND ERR_MULTIPLE_CALLBACK ERR_OUT_OF_RANGE ERR_PACKAGE_IMPORT_NOT_DEFINED ERR_PACKAGE_MAP_EXTERNAL_FILE ERR_PACKAGE_MAP_INVALID ERR_PACKAGE_MAP_KEY_NOT_FOUND ERR_PACKAGE_PATH_NOT_EXPORTED ERR_REQUIRE_ASYNC_MODULE ERR_REQUIRE_CYCLE_MODULE ERR_REQUIRE_ESM ERR_REQUIRE_ESM_RACE_CONDITION ERR_SERVER_ALREADY_LISTEN ERR_SERVER_NOT_RUNNING ERR_SOCKET_ALREADY_BOUND ERR_SOCKET_BAD_BUFFER_SIZE ERR_SOCKET_BAD_PORT ERR_SOCKET_BAD_TYPE ERR_SOCKET_BUFFER_SIZE ERR_SOCKET_CLOSED ERR_SOCKET_CLOSED_BEFORE_CONNECTION ERR_SOCKET_CONNECTION_TIMEOUT ERR_SOCKET_DGRAM_IS_CONNECTED ERR_SOCKET_DGRAM_NOT_CONNECTED ERR_SOCKET_DGRAM_NOT_RUNNING ERR_SOCKET_HANDLE_ADOPTED ERR_STREAM_ALREADY_FINISHED ERR_STREAM_CANNOT_PIPE ERR_STREAM_DESTROYED ERR_STREAM_ITER_MISSING_FLAG ERR_STREAM_NULL_VALUES ERR_STREAM_PREMATURE_CLOSE ERR_STREAM_PUSH_AFTER_EOF ERR_STREAM_UNABLE_TO_PIPE ERR_STREAM_UNSHIFT_AFTER_END_EVENT ERR_STREAM_WRAP ERR_STREAM_WRITE_AFTER_END ERR_SYSTEM_ERROR ERR_TEST_FAILURE ERR_TLS_ALPN_CALLBACK_INVALID_RESULT ERR_TLS_ALPN_CALLBACK_WITH_PROTOCOLS ERR_TLS_CERT_ALTNAME_FORMAT ERR_TLS_CERT_ALTNAME_INVALID ERR_TLS_DH_PARAM_SIZE ERR_TLS_HANDSHAKE_TIMEOUT ERR_TLS_INVALID_CONTEXT ERR_TLS_INVALID_PROTOCOL_VERSION ERR_TLS_INVALID_STATE ERR_TLS_PROTOCOL_VERSION_CONFLICT ERR_TLS_RENEGOTIATION_DISABLED ERR_TLS_RENEGOTIATION_UNSUPPORTED ERR_TLS_REQUIRED_SERVER_NAME ERR_TLS_SESSION_ATTACK ERR_TLS_SNI_FROM_SERVER ERR_UNESCAPED_CHARACTERS ERR_UNHANDLED_ERROR ERR_UNKNOWN_BUILTIN_MODULE ERR_UNKNOWN_CREDENTIAL ERR_UNKNOWN_ENCODING ERR_UNKNOWN_FILE_EXTENSION ERR_UNKNOWN_MODULE_FORMAT ERR_UNKNOWN_SIGNAL ERR_UNSUPPORTED_DIR_IMPORT ERR_UNSUPPORTED_ESM_URL_SCHEME ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING ERR_UNSUPPORTED_RESOLVE_REQUEST ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX ERR_USE_AFTER_CLOSE ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG ERR_WORKER_HANDLE_NOT_TRANSFERABLE ERR_WORKER_INIT_FAILED ERR_WORKER_INVALID_EXEC_ARGV ERR_WORKER_MESSAGING_ERRORED ERR_WORKER_MESSAGING_FAILED ERR_WORKER_MESSAGING_SAME_THREAD ERR_WORKER_MESSAGING_TIMEOUT ERR_WORKER_NOT_RUNNING ERR_WORKER_OUT_OF_MEMORY ERR_WORKER_PATH ERR_WORKER_UNSERIALIZABLE_ERROR ERR_WORKER_UNSUPPORTED_OPERATION " +
		"ERR_PNPM_FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE ERR_PNPM_OUTDATED_LOCKFILE ERR_PNPM_NO_MATCHING_VERSION ERR_PNPM_FETCH_404 ERR_PNPM_PEER_DEP_ISSUES ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL ERR_PNPM_UNSUPPORTED_ENGINE ERR_PNPM_NO_LOCKFILE"
	).split(" "),
);

/** Families of `ERR_*` codes of Node.js and the package managers that name no single cause. */
const COMMON_ERR_CODE =
	/^ERR_(?:HTTP|INTERNAL|INVALID|MISSING|PACKAGE|PNPM_RECURSIVE|REQUIRE|SOCKET|STREAM|UNHANDLED|UNKNOWN|UNSUPPORTED)(?:_|$)/;

/** Whether `word` is an error code with a closed public shape. */
export function isFailureCode(word: string): boolean {
	return (
		word.length <= MAX_NAME &&
		(ERRNO.has(word) ||
			OTHER_CODES.has(word) ||
			ERR_CODE.test(word) ||
			SQLITE_CODE.test(word) ||
			COMPILER_CODE.test(word))
	);
}

/** Whether `word` is the name of an exception class. A bare `Error` names nothing. */
export function isFailureClass(word: string): boolean {
	return word.length <= MAX_NAME && CLASS.test(word);
}

/**
 * Whether the failure name `name` is public by itself. A program can put any word in an `ERR_*`
 * code or in a class name, such as `JaneDoeError`. So those two count only when a list in this
 * file holds them. The other shapes hold no free word.
 */
export function isPublicFailureName(name: string): boolean {
	return (
		(!ERR_CODE.test(name) && !CLASS.test(name)) ||
		COMMON.has(name) ||
		PUBLIC_ERR_CODES.has(name)
	);
}

/** Whether `word`, which stands after `SQLSTATE` in an output, is an SQLSTATE code. */
export function isSqlState(word: string): boolean {
	return SQLSTATE_CODE.test(word);
}

/** Whether many unrelated failures share the code or class `name`, so it names none alone. */
export function isCommonFailureName(name: string): boolean {
	return (
		COMMON.has(name) ||
		ERRNO.has(name) ||
		COMPILER_CODE.test(name) ||
		COMMON_ERR_CODE.test(name) ||
		(isSqlState(name) && COMMON_SQLSTATE.test(name))
	);
}
