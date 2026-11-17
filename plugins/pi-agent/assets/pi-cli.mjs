// Resolve from this plugin's installed dependency graph, including packaged builds.
if (process.argv[2] === "--yomni-rpc") {
  process.argv.splice(2, 1);
  await import("@earendil-works/pi-coding-agent/rpc-entry");
} else {
  const entry = new URL(
    "./bundle/cli.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  );
  await import(entry.href);
}
