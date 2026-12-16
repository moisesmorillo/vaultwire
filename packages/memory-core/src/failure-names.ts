/**
 * The closed shapes of public failure names, and the names that many unrelated failures share.
 * A text of a command output has one of these shapes, or recall during work sends it only after
 * the check of the tracked files (agent-memory spec, "Recall when needed").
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

/** SQLite result codes: a primary code of the SQLite manual and an optional extended part. */
const SQLITE_CODE =
	/^SQLITE_(?:ABORT|AUTH|BUSY|CANTOPEN|CONSTRAINT|CORRUPT|EMPTY|ERROR|FORMAT|FULL|INTERNAL|INTERRUPT|IOERR|LOCKED|MISMATCH|MISUSE|NOLFS|NOMEM|NOTADB|NOTFOUND|PERM|PROTOCOL|RANGE|READONLY|SCHEMA|TOOBIG)(?:_[A-Z]+)*$/;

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
		"MODULE_NOT_FOUND D1_ERROR SQLITE_ERROR SQLITE_CONSTRAINT SQLITE_CONSTRAINT_UNIQUE SQLITE_CONSTRAINT_FOREIGNKEY SQLITE_CONSTRAINT_PRIMARYKEY SQLITE_CONSTRAINT_NOTNULL " +
		"ERR_ASSERTION ERR_BAD_REQUEST ERR_BAD_RESPONSE ERR_CANCELED ERR_CONNECTION_REFUSED ERR_MODULE_NOT_FOUND ERR_NETWORK ERR_REQUIRE_ESM ERR_TEST_FAILURE " +
		"AbortError AggregateError APIError ApiError ArgumentError ArithmeticError AssertionError AttributeError AxiosError BadRequestError BlockingIOError BrokenPipeError BufferError BuildError CalledProcessError CancelledError ChildProcessError ChunkedEncodingError ClientError CommandError CompileError ConfigError ConfigurationError ConflictError ConnectionAbortedError ConnectionError ConnectionRefusedError ConnectionResetError ConnectTimeoutError ConstraintError DataError DatabaseError DecodeError EOFError EnvironmentError ESLintError EslintError EvalError ExecaError FetchError FieldError FileExistsError FileNotFoundError FloatingPointError ForbiddenError FrozenError GraphQLError HTTPError HttpError ImportError IndentationError IndexError IntegrityError InterfaceError InternalError InternalServerError InterruptedError InvariantError IsADirectoryError JSONDecodeError JsonWebTokenError KeyError LoadError LookupError MaxRetryError MemoryError ModuleNotFoundError NameError NetworkError NewConnectionError NoMethodError NotADirectoryError NotFoundError NotImplementedError NotSupportedError OSError OperationalError OverflowError ParseError ParserError PermissionError PrismaClientInitializationError PrismaClientKnownRequestError PrismaClientUnknownRequestError PrismaClientValidationError ProcessLookupError ProgrammingError ProxyError QueryFailedError RangeError RecursionError ReferenceError RequestError RequestValidationError ResponseError RuntimeError SchemaError SecurityError SequelizeDatabaseError SequelizeValidationError ServerError SocketError SQLAlchemyError SSLError StandardError StaleElementReferenceError SyntaxError SystemError TabError TemplateSyntaxError TestingLibraryElementError TimeoutError TokenExpiredError TransformError TypeError UnauthorizedError UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError URIError URLError UsageError ValidationError ValueError WebDriverError ZeroDivisionError ZodError " +
		"ArgumentException ArgumentNullException ArgumentOutOfRangeException ArithmeticException ArrayIndexOutOfBoundsException AssertionException BeanCreationException ClassCastException ClassNotFoundException ConcurrentModificationException ConnectException DOMException DataIntegrityViolationException DbUpdateException ExecutionException FileNotFoundException FormatException HTTPException HttpException HttpRequestException IOException IllegalArgumentException IllegalStateException IndexOutOfBoundsException IndexOutOfRangeException InterruptedException InvalidCastException InvalidOperationException JsonProcessingException KeyNotFoundException LazyInitializationException MalformedURLException NoSuchElementException NoSuchFieldException NoSuchMethodException NotImplementedException NotSupportedException NullPointerException NullReferenceException NumberFormatException ParseException QueryException RuntimeException SQLException SocketException SocketTimeoutException SSLException StringIndexOutOfBoundsException TimeoutException TypeLoadException URISyntaxException UnknownHostException UnsupportedOperationException ValidationException"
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
