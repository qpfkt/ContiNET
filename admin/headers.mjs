import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const hashes = new Set();
for (const path of ["index.html", "404.html"]) {
  const html = readFileSync("out/" + path, "utf8");
  for (const [, script] of html.matchAll(
    /<script[^>]*>([\s\S]*?)<\/script>/g,
  )) {
    if (script)
      hashes.add(
        "'sha256-" + createHash("sha256").update(script).digest("base64") + "'",
      );
  }
}
writeFileSync(
  "out/_headers",
  `/*
  Content-Security-Policy: default-src 'self'; script-src 'self' ${[...hashes].join(" ")}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
`,
);
