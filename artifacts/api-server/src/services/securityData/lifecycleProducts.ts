/**
 * Which lifecycle products Kandryn loads, keyed by what the stack detector
 * (`stack/detector.ts`) reports. The ONE mapping file; only these products
 * are fetched and stored.
 *
 * "java" has no entry in the lifecycle source, so the Java backend maps to
 * the JDK distributions teams actually run, plus Spring, which the detector
 * names as the framework. Go is listed ahead of its detection (SD-1b adds it)
 * so its dates are already local when that lands.
 */
export const STACK_LIFECYCLE_PRODUCTS: Readonly<Record<string, readonly string[]>> = {
  "backend:nodejs": ["nodejs"],
  "backend:dotnet": ["dotnet"],
  "backend:python": ["python"],
  "backend:java-spring": [
    "eclipse-temurin",
    "oracle-jdk",
    "microsoft-build-of-openjdk",
    "amazon-corretto",
    "redhat-build-of-openjdk",
    "azul-zulu",
    "spring-framework",
    "spring-boot",
  ],
  "backend:go": ["go"],
  // M (MUMPS), M-1: no end-of-life product is looked up. The lifecycle source
  // has no entry for the M implementations, and guessing one would be worse
  // than saying nothing.
  "backend:vista": [],
  "backend:m": [],
  "frontend:angular": ["angular"],
  "frontend:vue": ["vue"],
  "frontend:react": ["react"],
};

/** Every product loaded, once each, in a stable order. */
export const LIFECYCLE_PRODUCTS: readonly string[] = [...new Set(Object.values(STACK_LIFECYCLE_PRODUCTS).flat())].sort();
