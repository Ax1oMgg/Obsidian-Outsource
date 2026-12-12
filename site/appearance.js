const themes = [
  ["t-pack", "T-Pack"],
  ["word", "Word"],
  ["obsidian", "Obsidian"],
  ["minimal", "Минимализм"],
  ["claude", "Claude"],
  ["google", "Google AI"],
  ["sepia", "Сепия"],
  ["graphite", "Графит"],
  ["sage", "Шалфей"],
  ["plum", "Слива"],
  ["cobalt", "Кобальт"],
  ["amber", "Янтарь"],
];

export function appearanceDialog(element, control) {
  const dialog = element("dialog", "", { className: "vkr-diff vkr-appearance" });
  const title = element("h2", "Оформление", { id: "vkr-appearance-title" });
  dialog.setAttribute("aria-labelledby", title.id);
  const close = control("Закрыть", "close", "vkr-button vkr-icon");
  close.onclick = () => dialog.close();
  const header = element("div", "", { className: "vkr-appearance-header" });
  header.append(title, close);
  const sample = element("section", "", { className: "vkr-theme-sample" });
  sample.append(element("strong", "Рабочий проект"),
    element("p", "Цвет, типографика и конструкция упаковки помогают прочитать её с первого взгляда."));
  const root = document.documentElement;

  function choices(label, key, options) {
    const group = element("fieldset", "", { className: "vkr-theme-" + key });
    group.append(element("legend", label));
    const selected = root.dataset[key === "theme" ? "vkrTheme" : "vkrFont"];
    const initial = options.some(([value]) => value === selected) ? selected : options[0][0];
    for (const [value, name] of options) {
      const input = element("input", "", { type: "radio", name: "vkr-" + key, value, checked: value === initial });
      const item = element("label", "", { className: "vkr-theme-option" });
      item.append(input);
      if (key === "theme") {
        const swatch = element("span", "", { className: "vkr-theme-swatch" });
        swatch.dataset.vkrTheme = value;
        swatch.setAttribute("aria-hidden", "true");
        swatch.append(element("i"), element("i"), element("i"));
        item.append(swatch);
      }
      input.onchange = () => {
        root.dataset[key === "theme" ? "vkrTheme" : "vkrFont"] = value;
        try { localStorage.setItem("vkr-" + key, value); } catch {}
      };
      item.append(element("span", name));
      group.append(item);
    }
    return group;
  }
  dialog.append(header, choices("Тема", "theme", themes),
    choices("Шрифт основного текста", "font", [["serif", "Антиква"], ["sans", "Гротеск"]]), sample);
  document.body.append(dialog);
  return () => dialog.showModal();
}
