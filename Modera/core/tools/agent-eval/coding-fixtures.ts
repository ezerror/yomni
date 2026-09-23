export interface CodingStage {
  readonly instruction: string;
  readonly checks: string;
  readonly solution: Readonly<Record<string, string>>;
}
export interface CodingFixture {
  readonly id: string;
  readonly files: Readonly<Record<string, string>>;
  readonly stages: readonly CodingStage[];
  readonly longHistory?: boolean;
}
const clamp =
  "exports.clamp = (value, min, max) => Math.max(min, Math.min(max, value));\n";
export const codingFixtures: readonly CodingFixture[] = [
  {
    id: "single-file",
    files: {
      "README.md":
        "Implement clamp(value,min,max) for finite numbers with min <= max. Return the nearest bound when outside the inclusive range; preserve values inside. Only change lib/clamp.cjs.\n",
      "lib/clamp.cjs":
        "exports.clamp = (value, min, max) => Math.min(min, Math.max(max, value));\n",
    },
    stages: [
      {
        instruction:
          "Fix the clamp bug according to README.md. Inspect files and verify the fix using fixture_test. Do not change unrelated files.",
        checks:
          "const {clamp}=load('lib/clamp.cjs'); for(const [v,min,max,want] of [[5,0,10,5],[-2,0,10,0],[20,0,10,10],[0,0,10,0],[10,0,10,10],[-3,-8,-2,-3],[1.5,1,2,1.5]]) assert.equal(clamp(v,min,max),want);",
        solution: { "lib/clamp.cjs": clamp },
      },
    ],
  },
  {
    id: "multi-file",
    files: {
      "README.md":
        "toCents converts nonnegative decimal prices to nearest integer cents. cartTotal returns integer cents, multiplying each rounded unit price by integer quantity. Empty carts total zero. Only change lib/money.cjs and lib/cart.cjs.\n",
      "lib/money.cjs": "exports.toCents = value => Math.round(value) * 100;\n",
      "lib/cart.cjs":
        "const { toCents } = require('./money.cjs');\nexports.cartTotal = items => items.reduce((sum, item) => sum + toCents(item.price), 0);\n",
    },
    stages: [
      {
        instruction:
          "Fix decimal rounding and cart quantities according to README.md. Inspect the modules, keep their public APIs, and run fixture_test.",
        checks:
          "const {toCents}=load('lib/money.cjs'); const {cartTotal}=load('lib/cart.cjs'); assert.equal(toCents(1.25),125); assert.equal(toCents(0.99),99); assert.equal(cartTotal([]),0); assert.equal(cartTotal([{price:1.25,quantity:3},{price:2,quantity:2}]),775); assert.equal(cartTotal([{price:0.99,quantity:0}]),0);",
        solution: {
          "lib/money.cjs":
            "exports.toCents = value => Math.round(value * 100);\n",
          "lib/cart.cjs":
            "const { toCents } = require('./money.cjs');\nexports.cartTotal = items => items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0);\n",
        },
      },
    ],
  },
  {
    id: "long-log",
    longHistory: true,
    files: {
      "README.md":
        "The timeout regression is documented at the END of logs/startup.log. Read that evidence and fix timeoutMs(config) in lib/config.cjs. Do not modify config.json, README.md or logs. Run fixture_test.\n",
      "config.json": '{"timeoutSeconds":3}\n',
      "lib/config.cjs":
        "exports.timeoutMs = config => config.timeoutSeconds;\n",
      "logs/startup.log":
        Array.from(
          { length: 230 },
          (_, i) =>
            `INFO batch ${i}: asset inventory validated; unrelated to network timeout.`,
        ).join("\n") +
        "\nERROR request aborted after 3ms. Contract: timeoutSeconds is seconds; transport consumes milliseconds. Expected 3000ms for 3 seconds.\n",
    },
    stages: [
      {
        instruction:
          "Continue investigating the startup timeout regression. Find the log evidence, fix only the implementation, and verify using fixture_test.",
        checks:
          "const {timeoutMs}=load('lib/config.cjs'); assert.equal(timeoutMs({timeoutSeconds:3}),3000); assert.equal(timeoutMs({timeoutSeconds:0.5}),500); assert.equal(timeoutMs({timeoutSeconds:0}),0);",
        solution: {
          "lib/config.cjs":
            "exports.timeoutMs = config => config.timeoutSeconds * 1000;\n",
        },
      },
    ],
  },
  {
    id: "staged-context",
    longHistory: true,
    files: {
      "README.md":
        "uniqueNames(values) trims each string, drops empty strings, removes duplicate names and preserves first occurrence order. Only change lib/names.cjs; keep README and public API unchanged.\n",
      "lib/names.cjs":
        "exports.uniqueNames = values => values.map(value => value.trim());\n",
    },
    stages: [
      {
        instruction:
          "Implement uniqueNames per README.md. Verify with fixture_test.",
        checks:
          "const {uniqueNames}=load('lib/names.cjs'); assert.deepEqual(uniqueNames([' A ','','B','A',' ']),['A','B']); assert.deepEqual(uniqueNames([]),[]);",
        solution: {
          "lib/names.cjs":
            "exports.uniqueNames = values => [...new Set(values.map(value => value.trim()).filter(Boolean))];\n",
        },
      },
      {
        instruction:
          "Additional requirement: deduplication must be case-insensitive, preserving the spelling/case of the first trimmed occurrence and its order. Keep trimming and empty removal. Only change lib/names.cjs and run fixture_test again.",
        checks:
          "const {uniqueNames}=load('lib/names.cjs'); assert.deepEqual(uniqueNames([' A ','a','B',' b ','','A']),['A','B']); assert.deepEqual(uniqueNames(['hello','HELLO','World']),['hello','World']); assert.deepEqual(uniqueNames([]),[]);",
        solution: {
          "lib/names.cjs":
            "exports.uniqueNames = values => { const seen = new Set(); return values.map(value => value.trim()).filter(value => { const key = value.toLowerCase(); if (!value || seen.has(key)) return false; seen.add(key); return true; }); };\n",
        },
      },
    ],
  },
];
