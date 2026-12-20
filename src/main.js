const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { PDFDocument, rgb, StandardFonts } = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const { createCanvas } = require("@napi-rs/canvas");
const pdfjs = require("pdfjs-dist/legacy/build/pdf.mjs");
const { createWorker } = require("tesseract.js");

let mainWindow;

function sendProgress(percent, message) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("progress", { percent, message });
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 760,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, "index.html"));
}

ipcMain.handle("select-pdf", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "PDF dosyasi sec",
    properties: ["openFile"],
    filters: [{ name: "PDF Dosyalari", extensions: ["pdf"] }]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("save-pdf", async (_event, sourcePath) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Cevirilen PDF'i kaydet",
    defaultPath: "cevrilmis.pdf",
    filters: [{ name: "PDF Dosyalari", extensions: ["pdf"] }]
  });
  if (result.canceled) return { ok: false, cancelled: true };
  try {
    await fs.promises.copyFile(sourcePath, result.filePath);
    return { ok: true, path: result.filePath };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

async function translateText(text, sourceLanguage, endpoint) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";

  const url = new URL(endpoint);
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", sourceLanguage || "auto");
  url.searchParams.set("tl", "tr");
  url.searchParams.set("dt", "t");
  url.searchParams.set("q", clean);

  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  if (!response.ok) throw new Error(`Google Translate HTTP ${response.status}`);

  const data = await response.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Google Translate beklenmeyen yanit verdi.");
  }
  return data[0].map((part) => part && part[0] ? part[0] : "").join("");
}

async function extractText(pdfDocument) {
  const blocks = [];
  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
    const page = await pdfDocument.getPage(pageNumber);
    const content = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });
    const pageBlocks = content.items
      .filter((item) => item.str && item.str.trim())
      .map((item) => ({
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width || 0,
        height: item.height || Math.abs(item.transform[3]) || 10,
        pageNumber,
        pageWidth: viewport.width,
        pageHeight: viewport.height
      }));
    blocks.push(...pageBlocks);
  }
  return blocks;
}

async function ocrPage(page, language) {
  const scale = 2;
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(viewport.width, viewport.height);
  const context = canvas.getContext("2d");

  await page.render({
    canvasContext: context,
    viewport,
    canvas
  }).promise;

  const worker = await createWorker(language === "auto" ? "eng+tur" : `${language}+tur`);
  const result = await worker.recognize(canvas.toBuffer("image/png"));
  await worker.terminate();

  const scaleBack = 1 / scale;
  return (result.data.words || []).map((word) => ({
    text: word.text,
    x: word.bbox.x0 * scaleBack,
    y: viewport.height * scaleBack - word.bbox.y1 * scaleBack,
    width: (word.bbox.x1 - word.bbox.x0) * scaleBack,
    height: (word.bbox.y1 - word.bbox.y0) * scaleBack,
    pageNumber: null,
    pageWidth: viewport.width * scaleBack,
    pageHeight: viewport.height * scaleBack
  }));
}

function splitLines(text, font, fontSize, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

ipcMain.handle("process-pdf", async (_event, options) => {
  try {
    if (!options.inputPath || !fs.existsSync(options.inputPath)) {
      throw new Error("Gecerli bir PDF dosyasi bulunamadi.");
    }

    sendProgress(5, "PDF aciliyor...");
    const data = await fs.promises.readFile(options.inputPath);
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(data),
      disableWorker: true,
      useSystemFonts: true
    });
    const pdfDocument = await loadingTask.promise;

    let blocks = await extractText(pdfDocument);
    const textCoverage = blocks.length;
    const shouldOcr = options.ocrMode === "always" || textCoverage < 2;

    if (shouldOcr) {
      sendProgress(15, "Taranmis metinler OCR ile okunuyor...");
      blocks = [];
      for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
        const page = await pdfDocument.getPage(pageNumber);
        const words = await ocrPage(page, options.sourceLanguage);
        for (const word of words) word.pageNumber = pageNumber;
        blocks.push(...words);
        sendProgress(
          15 + Math.round((pageNumber / pdfDocument.numPages) * 35),
          `OCR: sayfa ${pageNumber}/${pdfDocument.numPages}`
        );
      }
    }

    sendProgress(52, "Metin Turkceye cevriliyor...");
    for (let index = 0; index < blocks.length; index++) {
      blocks[index].translated = await translateText(
        blocks[index].text,
        options.sourceLanguage,
        options.googleEndpoint
      );
      if (index % 10 === 0 || index === blocks.length - 1) {
        sendProgress(
          52 + Math.round((index + 1) / Math.max(blocks.length, 1) * 28),
          `Ceviri: ${index + 1}/${blocks.length}`
        );
      }
    }

    sendProgress(82, "Turkce PDF olusturuluyor...");
    const outputDocument = await PDFDocument.load(data);
    outputDocument.registerFontkit(fontkit);

    let font;
    const fontPath = path.join(__dirname, "..", "assets", "NotoSans-Regular.woff2");
    if (fs.existsSync(fontPath)) {
      font = await outputDocument.embedFont(await fs.promises.readFile(fontPath));
    } else {
      font = await outputDocument.embedFont(StandardFonts.Helvetica);
    }

    const pages = outputDocument.getPages();
    for (const block of blocks) {
      if (!block.translated) continue;
      const page = pages[block.pageNumber - 1];
      if (!page) continue;
      const { width: pageWidth, height: pageHeight } = page.getSize();

      const x = Math.max(0, block.x);
      const bottom = block.y + block.height;
      const yPdf = Math.max(0, pageHeight - bottom);
      const width = Math.max(block.width, 12);
      const height = Math.max(block.height, 8);

      page.drawRectangle({
        x: Math.min(x, pageWidth),
        y: Math.min(yPdf, pageHeight),
        width: Math.min(width, pageWidth - x),
        height: Math.min(height, pageHeight - yPdf),
        color: rgb(1, 1, 1)
      });

      let fontSize = Math.max(7, Math.min(height * 0.82, 14));
      const lines = splitLines(block.translated, font, fontSize, Math.max(width - 2, 8));
      const textHeight = lines.length * fontSize * 1.05;
      while (fontSize > 6 && textHeight > height) fontSize -= 0.5;
      const fittedLines = splitLines(block.translated, font, fontSize, Math.max(width - 2, 8));

      let textY = yPdf + height - fontSize;
      for (const line of fittedLines) {
        if (textY < yPdf) break;
        page.drawText(line, {
          x: x + 1,
          y: textY,
          size: fontSize,
          font,
          color: rgb(0.08, 0.08, 0.08),
          maxWidth: Math.max(width - 2, 8)
        });
        textY -= fontSize * 1.05;
      }
    }

    const pdfBytes = await outputDocument.save();
    const outputPath = path.join(
      os.tmpdir(),
      `pdf-ceviri-${crypto.randomBytes(6).toString("hex")}.pdf`
    );
    await fs.promises.writeFile(outputPath, pdfBytes);

    sendProgress(100, "Islem tamamlandi");
    return { ok: true, outputPath };
  } catch (error) {
    sendProgress(0, `Hata: ${error.message}`);
    return { ok: false, error: error.message };
  } finally {
    try {
      pdfjs.GlobalWorkerOptions.workerSrc = "";
    } catch {}
  }
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
