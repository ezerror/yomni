const { app, nativeImage } = require("electron");
const { readFile, writeFile } = require("node:fs/promises");
const { resolve } = require("node:path");

// Keep every application icon derived from the approved artwork.
const assets = resolve(__dirname, "../../assets");
const sizes = [16, 24, 32, 48, 64, 128, 256];

app.whenReady().then(async () => {
  try {
    const source = nativeImage.createFromBuffer(
      await readFile(resolve(assets, "modera-source.png")),
    );
    if (source.isEmpty()) throw new Error("Cannot decode Modera icon source");
    // Reject opaque backgrounds before they reach taskbar and in-app icons.
    const bitmap = source.toBitmap();
    const { width, height } = source.getSize();
    const corners = [0, width - 1, width * (height - 1), width * height - 1];
    if (corners.some((pixel) => bitmap[pixel * 4 + 3] !== 0)) {
      throw new Error(
        "Modera icon must have transparent corners, not a background plate",
      );
    }
    const png = source
      .resize({ width: 256, height: 256, quality: "best" })
      .toPNG();
    await writeFile(resolve(assets, "modera.png"), png);
    await writeFile(
      resolve(assets, "modera-icon.json"),
      JSON.stringify({
        data: `data:image/png;base64,${png.toString("base64")}`,
      }) + "\n",
    );

    // Embed multiple PNG resolutions for Windows taskbar, shortcuts and Explorer.
    const header = Buffer.alloc(6 + sizes.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(sizes.length, 4);
    const frames = [];
    let offset = header.length;
    for (const [index, size] of sizes.entries()) {
      const frame = source
        .resize({ width: size, height: size, quality: "best" })
        .toPNG();
      const entry = 6 + index * 16;
      header[entry] = size === 256 ? 0 : size;
      header[entry + 1] = size === 256 ? 0 : size;
      header.writeUInt16LE(1, entry + 4);
      header.writeUInt16LE(32, entry + 6);
      header.writeUInt32LE(frame.length, entry + 8);
      header.writeUInt32LE(offset, entry + 12);
      frames.push(frame);
      offset += frame.length;
    }
    await writeFile(
      resolve(assets, "modera.ico"),
      Buffer.concat([header, ...frames]),
    );
    console.log(
      `Generated Modera PNG, runtime icon and ICO (${sizes.join(", ")}px)`,
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
});
