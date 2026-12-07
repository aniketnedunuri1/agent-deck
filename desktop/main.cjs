// Agent Deck desktop shell: runs the bundled Next.js server on loopback and shows it in a window.
const { app, BrowserWindow, dialog, ipcMain, shell, utilityProcess, nativeTheme } = require("electron");
const path = require("node:path");
const net = require("node:net");

const PORT = Number(process.env.AGENT_DECK_PORT || 4318);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let server;
let win;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

function portOpen() {
  return new Promise((resolve) => {
    const s = net.connect(PORT, "127.0.0.1");
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

async function startServer() {
  if (await portOpen()) return; // already running (e.g. a previous instance's server)
  server = utilityProcess.fork(path.join(__dirname, "server", "server.js"), [], {
    env: { ...process.env, PORT: String(PORT), HOSTNAME: "127.0.0.1", NODE_ENV: "production" },
    stdio: "inherit",
  });
  for (let i = 0; i < 100; i++) {
    if (await portOpen()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    title: "Agent Deck",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#191919" : "#ffffff",
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, "preload.cjs") },
  });
  // Links in transcripts open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  await win.loadURL(ORIGIN);
}

// Native "choose folder" sheet for the new-session dialog.
ipcMain.handle("pick-folder", async (e, defaultPath) => {
  const parent = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(parent, {
    title: "Choose a folder",
    buttonLabel: "Choose",
    defaultPath: typeof defaultPath === "string" ? defaultPath : app.getPath("home"),
    properties: ["openDirectory", "createDirectory"],
  });
  return r.canceled ? null : r.filePaths[0];
});

// Bring Agent Deck back in front after a Ghostty tab is opened behind the scenes.
ipcMain.handle("focus-app", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  app.focus({ steal: true });
  win.focus();
});

app.whenReady().then(async () => {
  await startServer();
  await createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => server?.kill());
