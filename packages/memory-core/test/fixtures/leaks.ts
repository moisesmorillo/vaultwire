/**
 * Failed command outputs with a value that must never leave the machine, for the leak tests of
 * recall during work. Every name, number and password is synthetic. Each output also ends with a
 * public error code, so a request starts and its body can be checked.
 * @packageDocumentation
 */

/** One output and the parts of it that no request may hold. */
export interface Leak {
	/** Output text, without the public error code. */
	output: string;
	/** Parts that must stay on the machine. */
	secret: readonly string[];
}

/** The leak cases, by a short name. */
export const LEAKS: Readonly<Record<string, Leak>> = {
	"shell export": {
		output: '+ export DB_PASSWORD="WINTER_2024"',
		secret: ["WINTER"],
	},
	"upper-case assignment": {
		output: "DB_PASSWORD: PROD_PW_77",
		secret: ["PROD_PW"],
	},
	"YAML assignment": {
		output: "db_password: PROD_PW_77",
		secret: ["PROD_PW"],
	},
	"command option": {
		output: "mysql -u root --password PROD_PW_77",
		secret: ["PROD_PW", "root"],
	},
	"label in a sentence": {
		output: "Invalid password supplied: WINTER_2024",
		secret: ["WINTER"],
	},
	"continued line": {
		output: "secret = \\\n  WINTER_2024",
		secret: ["WINTER"],
	},
	"error code as a value": {
		output: "DB_PASSWORD=ERR_WINTER_SNOW\nAPI_TOKEN: \\\nERR_WINTER_RAIN",
		secret: ["WINTER"],
	},
	"value below its label": {
		output: "Contraseña:\nERR_WINTER_SNOW",
		secret: ["WINTER"],
	},
	"password in a test name": {
		output: "✗ login uses password hunter2 for admin",
		secret: ["hunter2", "admin", "login"],
	},
	"person in a test line": {
		output: "● Patient Maria Lopez has a positive result",
		secret: ["Maria", "Lopez", "positive"],
	},
	"archive path": {
		output: "tar: Users/jdoe/Documents/taxes.pdf: Cannot open",
		secret: ["jdoe", "taxes"],
	},
	"quoted path with a space": {
		output: "open '/Users/jdoe/My Clients/acme/contract.pdf'",
		secret: ["jdoe", "Clients", "acme", "contract"],
	},
	"host and customer": {
		output: "GET build.acme-internal.com/customers/jane-doe.csv 404",
		secret: ["acme", "jane"],
	},
	"invoice number": { output: "invoice INV-20240017", secret: ["20240017"] },
	"person number": { output: "for SSN-123456789", secret: ["123456789"] },
	"upper-case value": { output: "EBSWYDPEHPKPXPAB", secret: ["EBSWY"] },
	"Cyrillic phrase": {
		output: "✗ пароль администратора зима двадцать",
		secret: ["пароль", "зима"],
	},
	"Chinese phrase": {
		output: "✗ 用户 密码 是 你好",
		secret: ["用户", "密码", "你好"],
	},
	"test parameter": {
		output: "FAILED tests/t.py::test_login[jane-hunter2]",
		secret: ["jane", "hunter2"],
	},
	"person in a class name": {
		output: "JaneDoeError: no such record",
		secret: ["Jane", "Doe"],
	},
	"person in an error code": {
		output: "ERR_JANE_DOE and ERR_INVALID_JANE_DOE",
		secret: ["JANE", "DOE"],
	},
	"person in an SQLite code": {
		output: "SQLITE_ERROR_JANE_DOE",
		secret: ["JANE", "DOE"],
	},
	"German label": {
		output: "Passwort:\nERR_WINTER_SNOW",
		secret: ["WINTER"],
	},
	"French label": {
		output: "Le mot de passe : ERR_WINTER_SNOW",
		secret: ["WINTER"],
	},
	"Go subtest data": {
		output: "    --- FAIL: TestLogin/jane_doe_hunter2 (0.00s)",
		secret: ["jane", "doe", "hunter2"],
	},
};
