let selectedFile = null;

const selectButton = document.querySelector("#selectButton");
const processButton = document.querySelector("#processButton");
const fileName = document.querySelector("#fileName");
const status = document.querySelector("#status");
const log = document.querySelector("#log");
const progressText = document.querySelector("#progressText");
const progressPercent = document.querySelector("#progressPercent");
const progressBar = document.querySelector("#progressBar");

function addLog(message) {
  const line = document.createElement("div");
  line.textContent = message;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

window.pdfCeviri.onProgress((value) => {
  progressText.textContent = value.message;
  progressPercent.textContent = `${value.percent}%`;
  progressBar.style.width = `${value.percent}%`;
  status.textContent = value.percent >= 100 ? "Tamamlandi" : "Isleniyor";
  addLog(value.message);
});

selectButton.addEventListener("click", async () => {
  selectedFile = await window.pdfCeviri.selectPdf();
  if (!selectedFile) return;
  fileName.textContent = selectedFile;
  processButton.disabled = false;
  status.textContent = "Hazir";
  addLog(`Secilen dosya: ${selectedFile}`);
});

processButton.addEventListener("click", async () => {
  processButton.disabled = true;
  status.textContent = "Isleniyor";
  const result = await window.pdfCeviri.processPdf({
    inputPath: selectedFile,
    sourceLanguage: document.querySelector("#sourceLanguage").value,
    ocrMode: document.querySelector("#ocrMode").value,
    googleEndpoint: document.querySelector("#googleEndpoint").value
  });

  processButton.disabled = false;
  if (!result.ok) {
    status.textContent = "Hata";
    addLog(`Hata: ${result.error}`);
    return;
  }

  const saveResult = await window.pdfCeviri.savePdf(result.outputPath);
  if (!saveResult.ok) {
    if (saveResult.cancelled) {
    addLog("Kaydetme iptal edildi.");
    status.textContent = "Hazir";
    return;
    }
    status.textContent = "Hata";
    addLog(`Kaydetme hatasi: ${saveResult.error}`);
    return;
  }
  status.textContent = "Tamamlandi";
  addLog(`Kaydedildi: ${saveResult.path}`);
});
