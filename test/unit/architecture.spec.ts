import * as fs from "fs";
import * as path from "path";

const MODULES_DIR = path.resolve(__dirname, "../../src/modules");

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

function extractImports(content: string): string[] {
  const imports: string[] = [];
  const regex = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    imports.push(match[1]);
  }
  return imports;
}

describe("Clean / Hexagonal Architecture boundaries", () => {
  const modules = fs
    .readdirSync(MODULES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  it("domain layer must not depend on NestJS, Express, Prisma, Redis, or HTTP/infrastructure", () => {
    const forbidden = [
      "@nestjs/",
      "express",
      "@prisma/client",
      "ioredis",
      "pg",
      "bcrypt",
      "jsonwebtoken",
      "prom-client",
      "@src/infrastructure/",
      "/infrastructure/",
      "/presentation/",
    ];

    const violations: string[] = [];
    for (const mod of modules) {
      const domainFiles = collectTsFiles(path.join(MODULES_DIR, mod, "domain"));
      for (const file of domainFiles) {
        const imports = extractImports(fs.readFileSync(file, "utf8"));
        for (const imp of imports) {
          if (forbidden.some((f) => imp.includes(f))) {
            violations.push(`${path.relative(MODULES_DIR, file)} -> ${imp}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("application layer must not depend on Express, Prisma, Redis, pg, bcrypt, or infrastructure adapters", () => {
    const forbidden = [
      "express",
      "@prisma/client",
      "ioredis",
      "pg",
      "bcrypt",
      "jsonwebtoken",
      "@src/infrastructure/",
      "/infrastructure/",
      "/presentation/",
    ];

    const violations: string[] = [];
    for (const mod of modules) {
      const appFiles = collectTsFiles(
        path.join(MODULES_DIR, mod, "application"),
      );
      for (const file of appFiles) {
        const imports = extractImports(fs.readFileSync(file, "utf8"));
        for (const imp of imports) {
          if (forbidden.some((f) => imp.includes(f))) {
            violations.push(`${path.relative(MODULES_DIR, file)} -> ${imp}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
