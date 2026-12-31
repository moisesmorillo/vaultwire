/**
 * Configuration of the schema library for the console document. The library reads this option
 * when it builds a schema, and a schema module builds its schemas when it loads. So the entry
 * imports this module before each module that imports a schema.
 *
 * Without the option, the library tests one time if it can compile a parser from text. The
 * Content Security Policy of the document forbids that, and the test is a policy violation.
 * @packageDocumentation
 */
import { config } from "zod";

config({ jitless: true });
