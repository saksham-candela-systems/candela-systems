/**
 * Indirection for `@/lib/db` used by service modules that the browser also
 * imports (for their server-function stubs). Plain helper functions in those
 * modules are tree-shaken from the client bundle; importing the server-only
 * database module through this shim keeps the build's import-protection check
 * pointed at this file (which only survives if live client code uses it)
 * instead of at the service module itself. Server behaviour is identical.
 */
export { getDb } from "@/lib/db";
