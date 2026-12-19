(() => {
  const key = "bedre-oekonomi-colors-v1";
  const presets = {
    default: { canvas: "#f4f6f2", paper: "#ffffff", ink: "#202b27", muted: "#69756f", green: "#286a4d", amber: "#a66b21", blue: "#405e86", line: "#e5e9e4" },
    dark: { canvas: "#171d1a", paper: "#232b26", ink: "#edf4ef", muted: "#afbeb4", green: "#72c99b", amber: "#e9ae60", blue: "#91b5ed", line: "#39463e" },
    warm: { canvas: "#f5eee4", paper: "#fffaf2", ink: "#392b23", muted: "#766455", green: "#416b50", amber: "#a15c1c", blue: "#47628a", line: "#e3d6c6" }
  };
  const names = Object.keys(presets.default);
  const valid = value => value && names.every(name => /^#[0-9a-f]{6}$/i.test(value[name]));
  let colors = { ...presets.default };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (valid(saved)) colors = saved;
  } catch {}
  function apply() {
    const root = document.documentElement;
    for (const name of names) root.style.setProperty("--" + name, colors[name]);
    root.style.colorScheme = (parseInt(colors.canvas.slice(1, 3), 16) * .2126
      + parseInt(colors.canvas.slice(3, 5), 16) * .7152
      + parseInt(colors.canvas.slice(5, 7), 16) * .0722) < 110 ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", colors.canvas);
  }
  apply();
  document.addEventListener("DOMContentLoaded", () => {
    const dialog = document.querySelector("#theme-dialog");
    if (!dialog) return;
    const inputs = [...dialog.querySelectorAll("[data-color]")];
    const status = dialog.querySelector("#theme-status");
    function sync() { for (const input of inputs) input.value = colors[input.dataset.color]; }
    function save() {
      apply();
      try {
        localStorage.setItem(key, JSON.stringify(colors));
        status.textContent = "Farver gemt i denne browser.";
      } catch {
        status.textContent = "Farverne kunne ikke gemmes i browseren.";
      }
    }
    sync();
    document.querySelector("#theme-open").addEventListener("click", () => dialog.showModal());
    for (const id of ["#theme-close", "#theme-done"]) {
      dialog.querySelector(id).addEventListener("click", () => dialog.close());
    }
    for (const input of inputs) {
      input.addEventListener("input", () => {
        colors[input.dataset.color] = input.value;
        save();
      });
    }
    for (const button of dialog.querySelectorAll("[data-theme]")) {
      button.addEventListener("click", () => {
        colors = { ...presets[button.dataset.theme] };
        sync();
        save();
      });
    }
    dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  });
})();
