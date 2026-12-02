// Relay override for login.php: KoL only sends people here when they're logged out, so this
// replaces the login screen and nothing else. kolmafia-version keeps kolmafia-xpra.json in
// data/ up to date with saved users and versions, and picks up version requests from there.
const {
  bufferToFile,
  cliExecuteOutput,
  fileToBuffer,
  formFields,
  getProperty,
  myHash,
  myName,
  setProperty,
  visitUrl,
  write,
} = require("kolmafia");

const STATE = "kolmafia-xpra.json";
const VERSION_REQUEST = "kolmafia-xpra-version-request.txt";
const PROGRESS = "kolmafia-xpra-progress.json";

function escape(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

function readState() {
  try {
    return JSON.parse(fileToBuffer(STATE) || "{}");
  } catch (e) {
    return {};
  }
}

function redirect(location) {
  write(
    `<html><head><meta http-equiv="refresh" content="0;url=${location}"></head>` +
      `<body><script>location.replace(${JSON.stringify(location)})</script></body></html>`,
  );
}

function login(name, devServer) {
  if (!name) return "Pick a character.";
  // Global, and read by LoginRequest when it picks which server to log in to.
  setProperty("useDevServer", devServer ? "true" : "false");
  // KoLmafia can't take a password from here, only use one it has stored.
  const output = cliExecuteOutput(`login ${name}`);
  if (loggedIn()) return null;
  return output.replace(/<[^>]*>/g, "").trim() || "Login failed.";
}

function requestVersion(rev) {
  if (!/^(latest|\d+)$/.test(rev)) return "Pick a version.";
  // Clear whatever the last switch left so the page doesn't act on it.
  bufferToFile("{}", PROGRESS);
  bufferToFile(rev, VERSION_REQUEST);
  return null;
}

// The same image KoLmafia's own login window shows. The relay serves KoLmafia's bundled images
// under /images/.
function logo() {
  const name = getProperty("loginWindowLogo").replace(/\.jpg$/, ".gif");
  return /^[\w-]+\.(gif|png)$/.test(name) ? `/images/${name}` : null;
}

// Runs in the browser. Both buttons stay busy until what they started has taken effect: a login
// until KoLmafia has a session, a switch until the restarted KoLmafia's relay answers.
const CLIENT = `
function setBusy(form, busy, text) {
  const button = form.querySelector("button");
  button.disabled = busy;
  button.classList.toggle("busy", busy);
  form.querySelector(".status").textContent = text || "";
  for (const other of document.forms) {
    if (other !== form) other.querySelector("button").disabled = busy;
  }
}

function showMessage(text) {
  const box = document.querySelector(".message");
  box.textContent = text || "";
  box.hidden = !text;
}

async function post(form) {
  const body = new URLSearchParams(new FormData(form));
  body.set("format", "json");
  const response = await fetch("/login.php", { method: "POST", body });
  return response.json();
}

// null while KoLmafia is down: Caddy answers with its own waiting page then.
async function status() {
  try {
    const response = await fetch("/kolmafia-xpra/status.ash", { cache: "no-store" });
    if (!response.ok) return null;
    return await response.json();
  } catch (e) {
    return null;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

document.querySelector("form[data-action=login]")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  showMessage();
  setBusy(form, true, "Logging in\u2026");

  // The POST only comes back once all of KoLmafia's login is done, so watch for the session
  // separately and go to the game as soon as there is one.
  let done = false;
  const posted = post(form).then(
    (result) => result,
    () => ({ ok: false, message: "Couldn't reach KoLmafia." }),
  );
  posted.then(() => (done = true));
  // The login command logs out first. Until it has, status can still be the old session that
  // sent people here.
  let loggedOut = false;
  while (!done) {
    const s = await status();
    if (s && !s.loggedIn) loggedOut = true;
    if (s && s.loggedIn && loggedOut) {
      setBusy(form, true, "Logged in. Loading the game\u2026");
      location.href = "/game.php";
      return;
    }
    await Promise.race([sleep(1000), posted]);
  }

  const result = await posted;
  if (result.ok) {
    location.href = "/game.php";
    return;
  }
  showMessage(result.message);
  setBusy(form, false);
});

document.querySelector("form[data-action=version]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const rev = form.rev.value;
  showMessage();
  setBusy(form, true, "Asking KoLmafia to restart\u2026");
  try {
    const result = await post(form);
    if (!result.ok) {
      showMessage(result.message);
      setBusy(form, false);
      return;
    }
  } catch (err) {
    showMessage("Couldn't reach KoLmafia.");
    setBusy(form, false);
    return;
  }

  // kolmafia-version downloads the jar while this KoLmafia keeps running, then restarts it.
  let lastChange = Date.now();
  let lastText = "";
  for (let s; (s = await status()); await sleep(500)) {
    const p = s.progress || {};
    if (p.state === "failed") {
      showMessage(p.message);
      setBusy(form, false);
      return;
    }
    let text = "Waiting for KoLmafia\u2026";
    if (p.state === "downloading") {
      const pct = p.total ? " " + Math.floor((100 * p.done) / p.total) + "%" : "";
      text = "Downloading r" + p.rev + pct + "\u2026";
    } else if (p.state === "restarting") {
      text = "Stopping KoLmafia\u2026";
    }
    if (text !== lastText) {
      lastText = text;
      lastChange = Date.now();
      setBusy(form, true, text);
    } else if (p.state !== "downloading" && Date.now() - lastChange > 30000) {
      showMessage("KoLmafia hasn't restarted. Check the KoLmafia window.");
      setBusy(form, false);
      return;
    }
  }

  setBusy(form, true, "Starting KoLmafia" + (rev === "latest" ? "" : " r" + rev) + "\u2026");
  while (!(await status())) await sleep(1500);
  location.replace("/login.php?switched=" + encodeURIComponent(rev));
});
`;

function page(state, message) {
  const logoUrl = logo();
  const users = state.users || [];
  const versions = state.versions || [];
  const selected = state.selected || "latest";

  const outdated =
    state.latest && state.running && String(state.latest) !== String(state.running);

  const userOptions = users
    .map((u) => `<option value="${escape(u)}">${escape(u)}</option>`)
    .join("");

  const versionOptions = [
    `<option value="latest"${selected === "latest" ? " selected" : ""}>Latest${state.latest ? ` (r${escape(state.latest)})` : ""}</option>`,
  ]
    .concat(
      versions.map((v) => {
        const running = String(v.rev) === String(state.running);
        // Kept short so it fits a phone-width select. ✓ marks a downloaded jar.
        const label = [`r${v.rev}`, v.date, running ? "running" : ""].filter(Boolean).join(" · ");
        const sel = String(v.rev) === selected ? " selected" : "";
        return `<option value="${escape(v.rev)}"${sel}>${escape(label)}${v.downloaded ? " ✓" : ""}</option>`;
      }),
    )
    .join("");

  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KoLmafia</title>
<style>
  body { font-family: Arial, sans-serif; background: #fff; color: #000; margin: 0; padding: 16px; }
  main { max-width: 360px; margin: 24px auto; }
  h1 { font-size: 18px; text-align: center; margin: 0 0 12px; }
  .logo { display: block; max-width: 100%; height: auto; margin: 0 auto 20px; }
  fieldset { border: 1px solid #000; margin: 0 0 16px; padding: 12px; }
  legend { font-weight: bold; padding: 0 4px; }
  label { display: block; margin: 8px 0 4px; font-size: 13px; }
  /* Under 16px and iOS zooms in when the field is focused. */
  select { width: 100%; box-sizing: border-box; padding: 8px; font-size: 16px; }
  button { margin-top: 12px; padding: 8px 20px; font-size: 16px; }
  .message { border: 1px solid #c00; color: #c00; padding: 8px; margin-bottom: 16px; }
  .actions { display: flex; align-items: center; gap: 16px; margin-top: 12px; }
  .actions button { margin: 0; }
  .check { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; white-space: nowrap; }
  .check input { margin: 0; width: 18px; height: 18px; }
  .group { display: flex; }
  .group select { flex: 1; min-width: 0; border-radius: 4px 0 0 4px; }
  .group button.icon { margin: 0; padding: 0 12px; border: 1px solid #767676; border-left: 0; border-radius: 0 4px 4px 0; }
  /* The spinner takes the icon's place rather than sitting beside it. */
  button.icon.busy { font-size: 0; }
  button.icon.busy::before { margin: 0; }
  @media (max-width: 480px) { main { margin-top: 8px; } .actions button { flex: 1; } }
  .hint { font-size: 12px; color: #555; }
  .status { font-size: 13px; margin-top: 8px; }
  .update { font-size: 13px; margin: 8px 0 0; }
  .update::before {
    content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px;
    border-radius: 50%; background: #d97706;
  }
  .status:empty { display: none; }
  button.busy::before {
    content: ""; display: inline-block; width: 12px; height: 12px; margin-right: 8px;
    vertical-align: -1px; border: 2px solid currentColor; border-right-color: transparent;
    border-radius: 50%; animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { button.busy::before { animation-duration: 3s; } }
  a { color: #000; }
</style>
</head><body><main>
<h1>KoLmafia${state.running ? ` r${escape(state.running)}` : ""}</h1>
${logoUrl ? `<img class="logo" src="${logoUrl}" alt="">` : ""}
<div class="message" role="alert"${message ? "" : " hidden"}>${message ? escape(message) : ""}</div>
<form method="post" action="/login.php" data-action="login">
<input type="hidden" name="action" value="login">
<fieldset><legend>Log in</legend>
${
  users.length
    ? `<select name="user" aria-label="Character">${userOptions}</select>
<div class="actions">
<button>Log in</button>
<label class="check"><input type="checkbox" name="devserver" value="1"${getProperty("useDevServer") === "true" ? " checked" : ""}> Dev server</label>
</div>
<div class="status" aria-live="polite"></div>`
    : `<p class="hint">No characters with a saved password yet.</p>`
}
</fieldset>
</form>
<form method="post" action="/login.php" data-action="version">
<input type="hidden" name="action" value="version">
<fieldset><legend>Version</legend>
<div class="group">
<select name="rev" aria-label="KoLmafia version">${versionOptions}</select>
<button class="icon" title="Switch to this version" aria-label="Switch to this version">🔄</button>
</div>
${outdated ? `<p class="update"><strong>Update available: r${escape(state.latest)}</strong> (you're on r${escape(state.running)})</p>` : ""}
<div class="status" aria-live="polite"></div>
</fieldset>
</form>
</main>
<script>${CLIENT}</script>
</body></html>`;
}

function restarting() {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="5;url=/">
<title>KoLmafia</title></head>
<body style="font-family: Arial, sans-serif; text-align: center; padding: 40px 16px">
<p>Restarting KoLmafia&hellip;</p></body></html>`;
}

function switchedMessage(state, requested) {
  const want = requested === "latest" ? state.latest : requested;
  if (!want || String(state.running) === String(want)) return null;
  return `Couldn't switch to r${want}, so KoLmafia is running r${state.running}.`;
}

// The same test as status.ash. A login that fails, like one KoLmafia makes by itself during
// rollover, clears the hash but leaves the name, and game.php can't load without a session.
function loggedIn() {
  return myName() !== "" && myHash() !== "";
}

// After some rollovers KoLmafia still has a name and hash but can't load game.php, and Caddy's
// waiting page would send people straight back to it forever. A request through the relay fails
// the same way, and if the session has just expired, KoLmafia logs in again first.
function sessionWorks() {
  try {
    return !!JSON.parse(visitUrl("api.php?what=status&for=kolmafia-xpra", false)).pwd;
  } catch (e) {
    return false;
  }
}

module.exports.main = function () {
  const fields = formFields();
  // The page's script asks for JSON. Without JavaScript the forms post normally.
  const json = fields.format === "json";

  let message = null;

  // A login goes ahead regardless, since that's the way out of a session that doesn't work.
  if (loggedIn() && fields.action !== "login") {
    if (json) return write(JSON.stringify({ ok: true, message: null }));
    if (sessionWorks()) return redirect("/game.php");
    message = `KoLmafia lost its session as ${myName()}. Log in again.`;
  }

  if (fields.action === "login") {
    message = login(fields.user, fields.devserver === "1");
    if (json) return write(JSON.stringify({ ok: !message, message }));
    if (!message) return redirect("/game.php");
  } else if (fields.action === "version") {
    message = requestVersion(fields.rev);
    if (json) return write(JSON.stringify({ ok: !message, message }));
    if (!message) return write(restarting());
  }

  const state = readState();
  if (!message && fields.switched) message = switchedMessage(state, fields.switched);
  write(page(state, message));
};
