// Agent Deck desktop shell: runs the bundled Next.js server on loopback and shows it in a window.
const { app, BrowserWindow, Menu, MenuItem, dialog, ipcMain, shell, utilityProcess, nativeTheme } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");

const PORT = Number(process.env.AGENT_DECK_PORT || 4318);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let server;
let win;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  if (win && !win.isDestroyed()) {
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

async function startServer(shared) {
  if (await portOpen()) {
    if (shared && !server) throw Error("Agent Deck port already in use. Close the other desktop server and reopen.");
    return;
  }
  server = utilityProcess.fork(path.join(__dirname, "server", "server.js"), [], {
    env: { ...process.env, DECK_DESKTOP_ORIGIN:shared || "", PORT: String(PORT), HOSTNAME: "127.0.0.1", NODE_ENV: "production" },
    stdio: "inherit",
  });
  for (let i = 0; i < 100; i++) {
    if (await portOpen()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

function sharedOrigin() {
  const file = path.join(app.getPath("userData"), "shared-url");
  const raw = process.env.DECK_SHARED_URL || (fs.existsSync(file) && fs.readFileSync(file,"utf8").trim());
  if (!raw) return;
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.href !== url.origin + "/" || !url.hostname.endsWith(".ts.net"))
    throw Error("Use the private Tailscale HTTPS origin for Agent Deck.");
  return url.origin;
}

async function createWindow(remote) {
  const origin = ORIGIN;
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    title: "Agent Deck",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#191919" : "#ffffff",
    webPreferences: { contextIsolation: true, sandbox: true, preload:path.join(__dirname,"preload.cjs"), ...(remote && {partition:"persist:shared-deck"}) },
  });
  // Links in transcripts open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  const window = win;
  window.on("focus", () => { win = window; });
  if (remote) {
    window.webContents.session.setPermissionRequestHandler((web, permission, callback) => callback(permission === "notifications" && web?.getURL() === ORIGIN + "/shared"));
    window.webContents.on("will-redirect", (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
  }
  window.webContents.on("will-navigate", (e, url) => {
    if (new URL(url).origin !== origin) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  while (!window.isDestroyed()) {
    try { await window.loadURL(remote ? origin+"/shared" : origin); return; }
    catch (error) {
      if (!remote || window.isDestroyed()) throw error;
      const {response} = await dialog.showMessageBox(window, {
        message:"Can’t reach your shared Agent Deck", detail:"Check Tailscale and your connection. Your work stays on the server.",
        buttons:["Retry","Close"],cancelId:1,
      });
      if (response) { window.close(); return; }
    }
  }
}

ipcMain.handle("open-local", async (e) => {
  if (e.senderFrame?.url !== ORIGIN + "/shared") return;
  const existing = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === ORIGIN + "/");
  if (existing) { existing.show(); existing.focus(); return; }
  await createWindow();
});

// Native "choose folder" sheet for the new-session dialog.
ipcMain.handle("pick-folder", async (e, defaultPath) => {
  if (!e.senderFrame || new URL(e.senderFrame.url).origin !== ORIGIN) return null;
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
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  app.focus({ steal: true });
  win.focus();
});

app.whenReady().then(async () => {
  const remote = sharedOrigin();
  if (remote) {
    const openTerminal = require("./ghostty.cjs").bridge({
      store:app.getPath("userData"),home:app.getPath("home"),executable:process.execPath,
      script:path.join(__dirname,"server","scripts","deck-terminal.mjs"),origin:remote,
      async roster() {
        const response=await fetch(ORIGIN+"/api/shared?view=dashboard",{
          headers:{"x-agent-deck":"1","x-deck-route":"residents"},redirect:"error",signal:AbortSignal.timeout(15000)
        });
        if(!response.ok) throw Error("Shared roster unavailable");
        return (await response.json()).rows;
      }
    });
    ipcMain.handle("open-ghostty",async (event,taskId,choice)=>{
      if(event.senderFrame?.url!==ORIGIN+"/shared" || typeof taskId!=="string" ||
          (choice!==undefined && typeof choice!=="string")) return {error:"Invalid terminal request."};
      try { return await openTerminal(taskId,choice); }
      catch { return {error:"Couldn’t open Ghostty. Check the Deck connection and macOS Automation permission."}; }
    });
    const menu = Menu.getApplicationMenu() ?? Menu.buildFromTemplate([{role:"appMenu"},{role:"editMenu"},{role:"viewMenu"},{role:"windowMenu"}]);
    menu.append(new MenuItem({label:"Deck",submenu:[
      {label:"Shared Agent Deck",click:()=>createWindow(remote)},
      {label:"Mac tools and local history",click:async()=>{await startServer(remote); await createWindow();}},
    ]}));
    Menu.setApplicationMenu(menu);
  }
  await startServer(remote);
  await createWindow(remote);
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow(remote));
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => server?.kill());
