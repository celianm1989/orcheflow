/** Interface de l'assistant de prompt : le formulaire, la prévisualisation et l'éditeur de modèles sont dessinés à partir des définitions de modèles. */
import {
  AGENTS_CHOICE, answerKey, answerProblems, copyTemplate, createField, createTemplate, currentPrompt, defaultTemplates, delegateLabel, fieldTypes, hasAnswers, hasOptions, loadTemplates,
  normalizeTemplate, OTHER_CHOICE, prefill, preparePrompt, promptLimit, promptSections, relevantFields, rememberAnswers, resolveAnswers, saveTemplates, templateLimits, templateProblem,
} from "./prompt-model.js";
import { domainOf, domains, missionsOf, missionTemplate } from "./professions.js";
import { skillIds, skills } from "./team-recommender.js";

export { hasAnswers, rememberAnswers };

/**
 * `dom` : fonctions de construction partagées avec l'interface. `getDraft` et `getSpace` donnent le brouillon et le projet affichés.
 * `onChange` enregistre le brouillon ; `moveFreeText` donne le texte du mode libre et le vide.
 */
export function createPromptBuilder({ host, storage, dom, getDraft, getSpace, getFreeText, moveFreeText, onChange, copyText, openLibrary, useTemplate }) {
  const { node, textButton, named, configField, configRow, formActions, submitButton, configMessage } = dom;
  let customs = storage ? loadTemplates(storage) : [];
  const templates = () => [...defaultTemplates, ...customs];
  const templateOf = (draft) => missionTemplate(templates().find(({ id }) => id === draft?.templateId), draft);
  let controlCount = 0;

  /** Dessine le contrôle d'un champ. `change` reçoit chaque nouvelle valeur. Renvoie l'élément et sa première zone de saisie. */
  function createControl(field, value, change, describedBy, labelId) {
    const id = `prompt-control-${++controlCount}`;
    const describe = (input) => { if (describedBy) input.setAttribute("aria-describedby", describedBy); return input; };
    const input = (type, name = field.label) => { const element = node("input"); element.type = type; element.setAttribute("aria-label", name); return describe(element); };

    if (field.type === "textarea") {
      const element = describe(node("textarea")); element.id = id; element.rows = 3; element.value = value ?? ""; element.placeholder = field.placeholder ?? "";
      element.oninput = () => change(element.value);
      return { element, id };
    }
    if (field.type === "text" || field.type === "number") {
      const element = describe(node("input")); element.id = id; element.type = field.type; element.value = value ?? ""; element.placeholder = field.placeholder ?? "";
      if (field.type === "number") { element.step = field.integer ? "1" : "any"; if (field.min !== undefined) element.min = field.min; if (field.max !== undefined) element.max = field.max; }
      // Une saisie qui n'est pas un nombre donne une valeur vide : elle est signalée au lieu d'être ignorée.
      element.oninput = () => change(element.validity.badInput ? "?" : element.value);
      if (!field.unit) return { element, id };
      const row = node("div", undefined, "builder-unit"); row.append(element, node("span", field.unit, "muted"));
      return { element: row, id };
    }
    if (field.type === "checkbox") {
      const label = node("label", undefined, "builder-check");
      const box = describe(node("input")); box.type = "checkbox"; box.id = id; box.checked = value === true;
      box.onchange = () => change(box.checked);
      label.append(box, node("span", field.label));
      return { element: label, id };
    }
    if (field.type === "list") {
      const items = [...value ?? []];
      const box = node("div", undefined, "builder-list"); box.setAttribute("role", "group"); if (labelId) box.setAttribute("aria-labelledby", labelId);
      const draw = (focus) => {
        if (!items.length) items.push("");
        box.replaceChildren(...items.map((item, index) => {
          const row = node("div");
          const line = input("text", `${field.label}, élément ${index + 1}`); line.value = item; line.placeholder = index ? "" : field.placeholder ?? "";
          line.oninput = () => { items[index] = line.value; change([...items]); };
          line.onkeydown = (event) => { if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) { event.preventDefault(); items.splice(index + 1, 0, ""); draw(index + 1); } };
          line.onpaste = (event) => {
            // Une liste collée remplit un élément par ligne.
            const lines = event.clipboardData.getData("text").split(/\r?\n/).map((entry) => entry.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean);
            if (lines.length < 2) return;
            event.preventDefault();
            items.splice(index, items[index].trim() ? 0 : 1, ...lines); change([...items]); draw(index + lines.length - 1);
          };
          if (field.colors) {
            // La couleur choisie complète le nom écrit à la main : « rose poudré #e8b4b8 ».
            const swatch = input("color", `${field.label}, couleur de l’élément ${index + 1}`); const code = /#[\da-f]{6}\b/i;
            const sync = () => { swatch.value = code.exec(items[index])?.[0].toLowerCase() ?? "#808080"; };
            swatch.oninput = () => { items[index] = code.test(items[index]) ? items[index].replace(code, swatch.value) : `${items[index]} ${swatch.value}`.trim(); line.value = items[index]; change([...items]); };
            line.addEventListener("input", sync); sync(); row.dataset.colors = ""; row.append(swatch);
          }
          row.append(line, named(textButton("✕", () => { items.splice(index, 1); change([...items]); draw(Math.max(0, index - 1)); }, "thread-action"), `Retirer l’élément ${index + 1} de « ${field.label} »`));
          return row;
        }), named(textButton("＋ Ajouter", () => { items.push(""); draw(items.length - 1); }, "link-button"), `Ajouter un élément à « ${field.label} »`));
        if (focus !== undefined) box.children[focus]?.querySelector("input:not([type=color])")?.focus();
      };
      draw();
      return { element: box };
    }

    const other = input("text", `${field.label}, autre réponse`); other.placeholder = "Précisez votre réponse";
    if (field.type === "multiselect") {
      const known = new Set((value ?? []).filter((item) => field.options.includes(item)));
      other.value = (value ?? []).filter((item) => !field.options.includes(item)).join(", ");
      const menu = node("details", undefined, "builder-menu"); const summary = node("summary");
      if (labelId) menu.setAttribute("aria-labelledby", labelId);
      const read = () => [...field.options.filter((option) => known.has(option)), ...(field.allowOther ? other.value.split(",").map((item) => item.trim()).filter(Boolean) : [])];
      const show = () => { const chosen = read(); summary.textContent = chosen.length ? chosen.join(", ") : "Choisir…"; summary.setAttribute("aria-label", `${field.label} : ${chosen.join(", ") || "aucun choix"}`); };
      const update = () => { show(); change(read()); };
      const list = node("div");
      list.append(...field.options.map((option) => {
        const label = node("label", undefined, "builder-check"); const box = node("input"); box.type = "checkbox"; box.checked = known.has(option);
        box.onchange = () => { if (box.checked) known.add(option); else known.delete(option); update(); };
        label.append(box, node("span", option));
        return label;
      }), ...(field.allowOther ? [other] : []));
      if (field.allowOther) { other.placeholder = "Autres, séparés par des virgules"; other.oninput = update; }
      menu.onkeydown = (event) => { if (event.key === "Escape" && menu.open) { event.preventDefault(); event.stopPropagation(); menu.open = false; summary.focus(); } };
      menu.append(summary, list); show();
      return { element: menu };
    }

    const choices = [...(field.delegable ? [[AGENTS_CHOICE, delegateLabel(field)]] : []), ...field.options.map((option) => [option, option]), ...(field.allowOther ? [[OTHER_CHOICE, "Autre…"]] : [])];
    const free = value !== undefined && value !== "" && !choices.some(([key]) => key === value);
    const selected = free && field.allowOther ? OTHER_CHOICE : value ?? "";
    other.value = free && field.allowOther ? value : "";
    other.hidden = selected !== OTHER_CHOICE;
    const pick = (next) => { other.hidden = next !== OTHER_CHOICE; change(next === OTHER_CHOICE ? other.value.trim() || OTHER_CHOICE : next); };
    other.oninput = () => change(other.value.trim() || OTHER_CHOICE);
    const wrapper = node("div", undefined, "builder-choice");
    if (field.type === "select") {
      const element = describe(node("select")); element.id = id;
      element.append(new Option("Choisir…", ""), ...(free && !field.allowOther ? [new Option(`${value} (n’est plus proposé)`, value)] : []), ...choices.map(([key, label]) => new Option(label, key)));
      element.value = selected;
      element.onchange = () => { pick(element.value); if (element.value === OTHER_CHOICE) other.focus(); };
      wrapper.append(element, other);
      return { element: wrapper, id };
    }
    wrapper.setAttribute("role", "radiogroup"); if (labelId) wrapper.setAttribute("aria-labelledby", labelId);
    wrapper.append(...choices.map(([key, label]) => {
      const row = node("label", undefined, "builder-check"); const box = describe(node("input")); box.type = "radio"; box.name = id; box.checked = key === selected;
      box.onchange = () => pick(key);
      row.append(box, node("span", label));
      return row;
    }), other);
    return { element: wrapper };
  }

  let view; // Éléments du formulaire affiché, mis à jour sans le reconstruire pendant la saisie.

  function update(draft) {
    const { template, rows, groups, preview, counter, state, regenerate, advancedLabel } = view;
    const { values, text, edited, stale } = currentPrompt(template, draft, getSpace());
    const relevant = new Set(relevantFields(template, values));
    const filled = (field) => hasAnswers({ answers: { value: values[field.id] === OTHER_CHOICE || values[field.id] === false ? "" : values[field.id] } });
    for (const { field, row, error } of rows) row.hidden = !relevant.has(field) || Boolean(field.advanced && !draft.advanced && error.hidden);
    for (const { block, count, fields } of groups) {
      const shown = rows.filter(({ field, row }) => fields.includes(field) && !row.hidden);
      block.hidden = !shown.length;
      count.textContent = `${shown.filter(({ field }) => filled(field)).length} sur ${shown.length}`;
    }
    const advanced = [...relevant].filter((field) => field.advanced);
    advancedLabel.parentElement.hidden = !advanced.length;
    const used = advanced.filter(filled).length;
    advancedLabel.textContent = `Options avancées${used ? ` · ${used} renseignée${used > 1 ? "s" : ""}` : ""}`;
    if (preview.value !== text) preview.value = text;
    const { length } = text.trim();
    counter.textContent = `${length.toLocaleString("fr")} / ${promptLimit.toLocaleString("fr")} caractères`;
    counter.toggleAttribute("data-over", length > promptLimit);
    regenerate.hidden = !edited;
    state.textContent = !edited ? "Mis à jour pendant la saisie. Vous pouvez modifier ce texte."
      : stale ? "Texte modifié à la main. Vos derniers changements du formulaire n’y figurent pas."
        : "Texte modifié à la main : c’est lui qui sera envoyé.";
  }

  function showProblem({ row, error }, message) {
    error.textContent = message ?? ""; error.hidden = !message;
    for (const control of row.querySelectorAll("input, select, textarea")) if (message) control.setAttribute("aria-invalid", "true"); else control.removeAttribute("aria-invalid");
  }

  function createRow(template, field, value, source, draft) {
    const row = node("div", undefined, "builder-field"); row.dataset.field = field.id;
    const labelId = `prompt-label-${++controlCount}`;
    const hint = node("p", field.description, "builder-hint"); hint.id = `${labelId}-hint`; hint.hidden = !field.description;
    const origin = node("p", undefined, "builder-origin"); origin.id = `${labelId}-origin`; origin.hidden = !source;
    const error = node("p", undefined, "notice"); error.id = `${labelId}-error`; error.setAttribute("role", "alert"); error.hidden = true;
    const entry = { field, row, error };
    const change = (next) => {
      draft.answers[answerKey(template, field)] = next;
      origin.hidden = true;
      if (!error.hidden) showProblem(entry, answerProblems(template, resolveAnswers(template, draft.answers, prefill(template, getSpace())))[field.id]);
      onChange(); update(draft);
    };
    const draw = (current, focus) => {
      const { element, id } = createControl(field, current, change, [hint.id, origin.id, error.id].join(" "), labelId);
      const mark = node("small", field.required ? "obligatoire" : "facultatif");
      const label = node(id && field.type !== "checkbox" ? "label" : "span", field.type === "checkbox" ? undefined : field.label, "builder-label"); label.id = labelId;
      if (id && field.type !== "checkbox") label.htmlFor = id;
      if (field.type === "checkbox") element.lastElementChild.append(" ", mark); else label.append(" ", mark);
      row.replaceChildren(...(field.type === "checkbox" ? [] : [label]), hint, element, origin, error);
      if (focus) row.querySelector("input, select, textarea, summary")?.focus();
    };
    if (source) {
      origin.append(`Repris ${source}. `, named(textButton("Effacer", () => {
        const empty = field.type === "list" || field.type === "multiselect" ? [] : "";
        change(empty); draw(empty, true);
      }, "link-button"), `Effacer « ${field.label} », repris ${source}`));
    }
    draw(value);
    return entry;
  }

  function rulesNote(rules) {
    const block = node("details", undefined, "builder-rules"); const items = node("ul"); items.append(...rules.map((rule) => node("li", rule)));
    block.append(node("summary", `Règles toujours ajoutées à la demande (${rules.length})`), items);
    return block;
  }

  function templateSelect(draft) {
    const select = node("select"); select.id = "prompt-template";
    const options = (label, items) => { const block = node("optgroup"); block.label = label; block.append(...items.map(({ id, name, icon }) => new Option(`${icon ?? ""} ${name}`.trim(), id))); return block; };
    const general = defaultTemplates.filter((template) => template.general); const technical = defaultTemplates.filter((template) => !template.general);
    const domain = domainOf(draft.domainId);
    const missions = missionsOf(draft.domainId, draft.profession).map(({ templateId, name }) => { const template = defaultTemplates.find(({ id }) => id === templateId); return { id: name ? `${templateId}|${name}` : templateId, icon: template.icon, name: name ?? template.name }; });
    const listed = new Set(missions.map(({ id }) => id));
    const others = (items) => items.filter(({ id }) => !listed.has(id));
    select.append(new Option("Choisissez une mission…", ""), ...(domain ? [options(draft.profession || domain.name, missions)] : []), ...(customs.length ? [options("Mes modèles", customs)] : []),
      options(domain ? "Autres missions" : "Tous métiers", others(general)), options("Numérique et logiciel", others(technical)));
    const template = templateOf(draft);
    select.value = template?.choice?.mission ? `${template.id}|${template.choice.mission}` : template?.id ?? "";
    // La mission d'un autre métier du domaine reste affichée.
    if (template && !select.value) { select.options[0].after(new Option(`${template.icon} ${template.name}`, `${template.id}|${template.choice.mission}`)); select.selectedIndex = 1; }
    select.onchange = () => {
      const [templateId, mission] = select.value.split("|");
      draft.templateId = templateId; if (mission) draft.mission = mission; else delete draft.mission;
      onChange(); show(); host.querySelector("#prompt-template").focus();
    };
    return select;
  }

  /** Domaine, puis métier facultatif. Ils orientent vers des missions sans jamais en interdire une autre, et les réponses saisies restent. */
  function professionSelects(draft) {
    const select = (id, label, first, items, value, change) => {
      const wrapper = node("label", label); const element = node("select"); element.id = id;
      element.append(new Option(first, ""), ...items.map(([key, text]) => new Option(text, key))); element.value = value ?? "";
      element.onchange = () => { change(element.value); onChange(); show(); host.querySelector(`#${id}`).focus(); };
      wrapper.append(element);
      return wrapper;
    };
    const set = (key) => (value) => {
      if (value) draft[key] = value; else delete draft[key];
      if (key === "domainId") { delete draft.profession; if (!missionsOf(value).some(({ templateId, name }) => templateId === draft.templateId && name === draft.mission)) delete draft.mission; }
    };
    const domain = domainOf(draft.domainId);
    return [select("prompt-domain", "Domaine", "Tous les domaines", domains.map(({ id, name, icon }) => [id, `${icon} ${name}`]), domain?.id, set("domainId")),
      ...(domain ? [select("prompt-profession", "Métier (facultatif)", "Tous les métiers", domain.professions.map(({ name }) => [name, name]), draft.profession, set("profession"))] : [])];
  }

  /** Reconstruit l'assistant pour le brouillon et le projet affichés. */
  function show() {
    const draft = getDraft();
    if (!draft) return;
    draft.answers ??= {};
    const space = getSpace();
    if (draft.templateId === undefined) Object.assign(draft, { templateId: space?.promptAnswers?.templateId ?? "" }, draft.domainId ? {} : space?.promptAnswers?.choice);
    const template = templateOf(draft);
    const head = node("div", undefined, "builder-head");
    const label = node("label", "Mission"); label.append(templateSelect(draft));
    const actions = node("div", undefined, "config-actions");
    actions.append(textButton("Gérer les modèles", openLibrary));
    head.append(...professionSelects(draft), label, actions);
    const problem = node("p", undefined, "notice"); problem.setAttribute("role", "alert"); problem.hidden = true;
    if (!template) {
      view = { problem };
      host.replaceChildren(head, problem, node("p", "Choisissez une mission, ou partez de votre domaine et de votre métier pour voir les plus courantes. Quelques réponses suffisent : Orcheflow rédige la demande à partir d’elles, sans appeler de modèle.", "muted"));
      return;
    }
    actions.append(textButton("Réinitialiser", () => {
      if (!window.confirm("Effacer toutes les réponses du formulaire et le texte modifié ? Les informations du projet seront proposées à nouveau. Le texte du mode libre est conservé.")) return;
      for (const key of ["text", "base", "advanced"]) delete draft[key];
      draft.answers = {};
      onChange(); show(); host.querySelector("#prompt-template").focus();
    }));

    const proposed = prefill(template, space);
    const values = resolveAnswers(template, draft.answers, proposed);
    const rows = template.fields.map((field) => createRow(template, field, values[field.id], draft.answers[answerKey(template, field)] === undefined ? proposed[field.id]?.source : undefined, draft));
    const form = node("div", undefined, "builder-form"); form.tabIndex = -1;
    const groups = [...new Set(template.fields.map(({ group }) => group))].map((name, index) => {
      const fields = template.fields.filter(({ group }) => group === name);
      const block = node("details", undefined, "builder-group"); block.open = index === 0 || fields.some(({ required }) => required);
      const title = node("summary", name); const count = node("small"); title.append(count);
      block.append(title, ...rows.filter(({ field }) => fields.includes(field)).map(({ row }) => row));
      return { block, count, fields };
    });
    const advanced = node("label", undefined, "builder-check builder-advanced"); const box = node("input"); box.type = "checkbox"; box.checked = Boolean(draft.advanced);
    const advancedLabel = node("span"); advanced.append(box, advancedLabel);
    box.onchange = () => { if (box.checked) draft.advanced = true; else delete draft.advanced; onChange(); update(draft); };
    const waiting = getFreeText().trim() ? node("p", "Votre texte du mode libre est conservé. Il ne part pas avec le formulaire. ", "builder-hint") : undefined;
    const notes = template.fields.find(({ id, type }) => id === "notes" && type === "textarea");
    if (waiting && notes) waiting.append(textButton("Le déplacer dans les instructions complémentaires", () => {
      draft.answers[answerKey(template, notes)] = [values.notes, moveFreeText()].filter((item) => item?.trim()).join("\n\n");
      onChange(); show();
    }, "link-button"));
    form.append(...(template.description ? [node("p", template.description, "muted")] : []), ...(template.rules?.length ? [rulesNote(template.rules)] : []), ...(waiting ? [waiting] : []), ...groups.map(({ block }) => block), advanced);

    const side = node("section", undefined, "builder-preview"); side.setAttribute("aria-label", "Prompt généré");
    const preview = node("textarea"); preview.setAttribute("aria-label", "Prompt généré, modifiable"); preview.spellcheck = true;
    preview.oninput = () => {
      // La référence permet de signaler qu'un changement du formulaire n'est pas dans le texte modifié.
      if (draft.text === undefined) draft.base = currentPrompt(template, draft, getSpace()).generated;
      draft.text = preview.value; onChange(); update(draft);
    };
    const regenerate = textButton("Reprendre le texte du formulaire", () => {
      if (!window.confirm("Remplacer le texte modifié à la main par celui du formulaire ?")) return;
      delete draft.text; delete draft.base; onChange(); update(draft); preview.focus();
    });
    const state = node("p", undefined, "builder-hint"); state.setAttribute("role", "status");
    const counter = node("small", undefined, "builder-counter");
    const expand = textButton("Voir le prompt complet", () => {
      const full = columns.dataset.view !== "prompt";
      columns.dataset.view = full ? "prompt" : "form";
      for (const button of [expand, back]) button.textContent = full ? "Revenir au formulaire" : "Voir le prompt complet";
      (full ? preview : form).focus();
    });
    // Sur un petit écran, une seule colonne est visible : le bouton est aussi sous le formulaire.
    const back = textButton("Voir le prompt complet", () => expand.click(), "builder-switch");
    const tools = node("div", undefined, "config-actions"); tools.append(textButton("Copier", () => copyText(preview.value)), regenerate, expand);
    const title = node("div", undefined, "home-heading"); title.append(node("h2", "Prompt"), counter);
    side.append(title, state, preview, tools);
    form.append(back);
    const columns = node("div", undefined, "builder-columns"); columns.dataset.view = "form"; columns.append(form, side);
    view = { template, rows, groups, preview, counter, state, regenerate, advancedLabel, problem, columns, expand };
    host.replaceChildren(head, problem, columns);
    update(draft);
  }

  /** Contrôle la demande. Renvoie undefined et montre le premier champ concerné si elle n'est pas prête. */
  function prepare() {
    const draft = getDraft();
    const template = templateOf(draft);
    const result = preparePrompt(template, draft, getSpace());
    view.problem.textContent = result.problem ?? ""; view.problem.hidden = !result.problem;
    if (!template) { if (result.problem) host.querySelector("#prompt-template").focus(); return undefined; }
    for (const row of view.rows) showProblem(row, result.problems?.[row.field.id]);
    update(draft);
    if (!result.problem) return result;
    const first = view.rows.find(({ error }) => !error.hidden);
    if (first) {
      if (view.columns.dataset.view === "prompt") view.expand.click();
      first.row.closest("details").open = true;
      first.row.scrollIntoView({ block: "center" });
      first.row.querySelector("input, select, textarea, summary")?.focus({ preventScroll: true });
    } else view.preview.focus();
    return undefined;
  }

  function changeCustoms(next) {
    if (!storage || !saveTemplates(storage, next)) { configMessage("Enregistrement impossible : le stockage local est indisponible ou plein."); return false; }
    customs = next;
    return true;
  }

  const details = (template) => `${template.fields.length} champ${template.fields.length > 1 ? "s" : ""}${template.fields.some(({ required }) => required) ? `, dont ${template.fields.filter(({ required }) => required).length} obligatoire(s)` : ""}`;
  /** Bibliothèque de modèles, dans la configuration. */
  function showLibrary(content) {
    configMessage();
    const row = (template, custom) => {
      const line = configRow(`${template.icon ?? ""} ${template.name}`.trim(), details(template), template.description,
        named(textButton("Utiliser", () => useTemplate(template.id)), `Utiliser le modèle ${template.name}`),
        ...(custom ? [named(textButton("Modifier", () => editTemplate(content, template)), `Modifier le modèle ${template.name}`)] : []),
        named(textButton("Dupliquer", () => editTemplate(content, copyTemplate(templates(), template, crypto.randomUUID()))), `Dupliquer le modèle ${template.name}`),
        ...(custom ? [named(textButton("Supprimer", () => {
          if (!window.confirm(`Supprimer définitivement le modèle « ${template.name} » ? Les demandes déjà envoyées et les réponses en cours de saisie sont conservées.`)) return;
          if (changeCustoms(customs.filter(({ id }) => id !== template.id))) showLibrary(content);
        }, "danger"), `Supprimer le modèle ${template.name}`)] : []));
      return line;
    };
    const list = (items, custom) => { const block = node("div", undefined, "config-list"); block.append(...items.map((template) => row(template, custom))); return block; };
    const heading = node("div", undefined, "home-heading");
    heading.append(node("h3", "Mes modèles"), textButton("＋ Nouveau modèle", () => editTemplate(content, { ...createTemplate(crypto.randomUUID()), fields: [createField(crypto.randomUUID())] })));
    content.replaceChildren(node("p", "Un modèle définit les champs du mode guidé. Vos modèles sont enregistrés dans ce navigateur et utilisables dans tous vos projets.", "muted"),
      heading, customs.length ? list(customs, true) : node("p", "Aucun modèle personnel. Créez-en un, ou dupliquez un modèle d’Orcheflow pour l’adapter.", "muted"),
      node("h3", "Modèles d’Orcheflow"), list(defaultTemplates, false));
  }

  function editTemplate(content, source) {
    configMessage();
    const draft = structuredClone(source);
    const known = customs.some(({ id }) => id === draft.id);
    const form = node("form", undefined, "template-form"); form.noValidate = true; // templateProblem contrôle les champs.
    const fieldList = node("div", undefined, "template-fields");
    const openFields = new Set(draft.fields.length === 1 ? [draft.fields[0].id] : []);
    const bind = (wrapper, target, key, after) => { const input = wrapper.querySelector("input, textarea, select"); input.required = false; input.addEventListener("input", () => { target[key] = input.value; after?.(); }); return wrapper; };
    const selectField = (label, options, value, change) => {
      const wrapper = node("label", label); const select = node("select"); select.append(...options.map(([key, text]) => new Option(text, key))); select.value = value;
      select.onchange = () => change(select.value); wrapper.append(select);
      return wrapper;
    };
    const toggle = (label, field, key, after) => { const wrapper = node("label", undefined, "check"); const box = node("input"); box.type = "checkbox"; box.checked = Boolean(field[key]); box.onchange = () => { field[key] = box.checked; after?.(); }; wrapper.append(box, label); return wrapper; };

    function fieldCard(field, index) {
      const card = node("details", undefined, "template-field"); card.open = openFields.has(field.id);
      card.ontoggle = () => { if (card.open) openFields.add(field.id); else openFields.delete(field.id); };
      const summary = node("summary"); const words = node("span"); const hint = node("small");
      const title = () => { words.textContent = field.label.trim() || `Champ ${index + 1}, sans intitulé`; hint.textContent = ` · ${fieldTypes[field.type]}${field.required ? " · obligatoire" : ""}`; };
      title(); summary.append(words, hint);
      const redraw = (selector) => { const position = [...fieldList.children].indexOf(card); const next = fieldCard(field, index); card.replaceWith(next); if (selector) fieldList.children[position].querySelector(selector)?.focus(); };
      const move = (offset) => { draft.fields.splice(index, 1); draft.fields.splice(index + offset, 0, field); drawFields(); const buttons = [...fieldList.children[index + offset].querySelectorAll(".template-move")]; (buttons[offset < 0 ? 0 : 1].disabled ? buttons.find(({ disabled }) => !disabled) : buttons[offset < 0 ? 0 : 1])?.focus(); };
      const tools = node("div", undefined, "config-actions");
      const name = field.label || `champ ${index + 1}`;
      const up = named(textButton("↑ Monter", () => move(-1), "template-move"), `Monter « ${name} »`); up.disabled = index === 0;
      const down = named(textButton("↓ Descendre", () => move(1), "template-move"), `Descendre « ${name} »`); down.disabled = index === draft.fields.length - 1;
      tools.append(up, down, named(textButton("Supprimer le champ", () => { draft.fields.splice(index, 1); drawFields(); addButton.focus(); }, "danger"), `Supprimer le champ « ${name} »`));

      const value = (key, label, options) => bind(configField(label, key, field[key], options), field, key, title);
      const type = selectField("Type de champ", Object.entries(fieldTypes), field.type, (next) => { field.type = next; if (hasOptions(field)) field.options ??= []; redraw("select"); });
      const grid = node("div", undefined, "config-grid");
      grid.append(type, selectField("Section du prompt", Object.entries(promptSections), field.target, (next) => { field.target = next; }),
        value("group", "Rubrique du formulaire", { max: templateLimits.label, list: "template-groups" }),
        ...(hasOptions(field) || field.type === "checkbox" ? [] : [value("placeholder", "Exemple affiché (placeholder)", { max: templateLimits.placeholder })]));
      const extras = [];
      let drawDefault = () => {};
      if (hasOptions(field)) {
        const options = configField("Choix proposés, un par ligne", "options", (field.options ?? []).join("\n"), { rows: 4 });
        options.lastElementChild.required = false;
        options.lastElementChild.oninput = (event) => { field.options = event.target.value.split("\n").map((line) => line.trim()).filter(Boolean); drawDefault(); };
        extras.push(options, toggle("Proposer « Autre » avec une réponse libre", field, "allowOther", () => drawDefault()));
        if (field.type !== "multiselect") extras.push(toggle("Proposer de laisser les agents choisir", field, "delegable", () => drawDefault()));
      }
      if (field.type === "list") extras.push(toggle("Ajouter un sélecteur de couleurs", field, "colors", () => drawDefault()));
      if (field.type === "number") {
        const limits = node("div", undefined, "config-grid");
        for (const [key, label] of [["min", "Minimum"], ["max", "Maximum"]]) {
          const wrapper = configField(label, key, field[key] ?? ""); const input = wrapper.lastElementChild; input.type = "number"; input.step = "any"; input.required = false;
          input.oninput = () => { if (input.value === "") delete field[key]; else field[key] = Number(input.value); drawDefault(); };
          limits.append(wrapper);
        }
        limits.append(value("unit", "Unité (facultative)", { max: 30 }));
        extras.push(limits);
      }
      const initial = node("div", undefined, "builder-field");
      const labelId = `prompt-label-${++controlCount}`;
      drawDefault = () => {
        const text = node("span", field.type === "checkbox" ? "Valeur par défaut" : "Valeur par défaut (facultative)", "builder-label"); text.id = labelId;
        initial.replaceChildren(text, createControl({ ...field, label: field.type === "checkbox" ? "Cochée au départ" : "Valeur par défaut", placeholder: "", options: field.options ?? [] },
          // Un changement de type rend l'ancienne valeur inutilisable.
          Array.isArray(field.default) === ["list", "multiselect"].includes(field.type) ? field.default : undefined, (next) => { field.default = next; }, undefined, labelId).element);
      };
      drawDefault();
      const condition = field.when && draft.fields.find(({ id }) => id === field.when.field);
      const when = node("p", condition && `Affiché selon la réponse à « ${condition.label} ». `, "muted");
      if (condition) when.append(textButton("Toujours afficher", () => { delete field.when; redraw("input"); }, "link-button"));
      const checks = node("div", undefined, "template-checks");
      const essential = toggle("Option avancée, masquée au départ", field, "advanced");
      const syncRequired = () => { title(); const box = essential.querySelector("input"); box.disabled = field.required; if (field.required) { box.checked = false; field.advanced = false; } };
      checks.append(toggle("Obligatoire", field, "required", syncRequired), essential, toggle("Reproposer la réponse dans le même projet", field, "remember"));
      syncRequired();
      card.append(summary, value("label", "Intitulé", { max: templateLimits.label }), grid, value("description", "Aide (facultative)", { max: templateLimits.help }), ...extras, initial, ...(condition ? [when] : []), checks, tools);
      return card;
    }
    const groupNames = node("datalist"); groupNames.id = "template-groups";
    const heading = node("h3");
    function drawFields() {
      heading.textContent = `Champs · ${draft.fields.length}`;
      groupNames.replaceChildren(...[...new Set(draft.fields.map(({ group }) => group))].map((name) => new Option(name)));
      fieldList.replaceChildren(...draft.fields.map(fieldCard));
    }
    const addButton = textButton("＋ Ajouter un champ", () => {
      const field = { ...createField(crypto.randomUUID()), group: draft.fields.at(-1)?.group || "Demande" };
      draft.fields.push(field); openFields.add(field.id); drawFields();
      const card = fieldList.lastElementChild; card.scrollIntoView({ block: "nearest" }); card.querySelector("input").focus();
    });
    drawFields();
    const skillChoice = node("details", undefined, "template-skills"); const skillSummary = node("summary"); const skillList = node("div", undefined, "template-checks");
    draft.skills ??= {};
    const countSkills = () => { const count = Object.keys(draft.skills).length; skillSummary.textContent = `Compétences utiles, pour recommander une équipe · ${count || "aucune"}`; };
    skillList.append(...skillIds.map((id) => {
      const wrapper = node("label", undefined, "check"); const box = node("input"); box.type = "checkbox"; box.checked = Boolean(draft.skills[id]);
      const weight = draft.skills[id] ?? 2; // Une compétence décochée puis recochée garde son importance.
      box.onchange = () => { if (box.checked) draft.skills[id] = weight; else delete draft.skills[id]; countSkills(); };
      wrapper.append(box, skills[id].label);
      return wrapper;
    }));
    countSkills(); skillChoice.append(skillSummary, skillList);
    form.append(node("h3", known ? "Modifier le modèle" : "Nouveau modèle"),
      bind(configField("Nom", "name", draft.name, { max: templateLimits.name }), draft, "name"),
      bind(configField("Description (facultative)", "description", draft.description, { max: templateLimits.description }), draft, "description"),
      bind(configField("Rôle écrit dans le prompt (facultatif)", "role", draft.role, { rows: 2, max: templateLimits.role }), draft, "role"),
      node("small", "Ce rôle s’ajoute à ceux des agents, sans les remplacer. Un modèle ne donne aucune permission."),
      skillChoice, heading, groupNames, fieldList, addButton,
      formActions(textButton("Annuler", () => showLibrary(content)), submitButton("Enregistrer")));
    form.onkeydown = (event) => { if (event.key === "Enter" && event.target.matches?.("input")) event.preventDefault(); };
    form.onsubmit = (event) => {
      event.preventDefault();
      const now = new Date().toISOString();
      const next = { ...normalizeTemplate(draft), createdAt: draft.createdAt ?? now, updatedAt: now };
      const problem = templateProblem(templates(), next);
      if (problem) { configMessage(problem); content.parentElement.querySelector("#config-message").scrollIntoView({ block: "nearest" }); return; }
      if (changeCustoms(known ? customs.map((item) => item.id === next.id ? next : item) : [...customs, next])) { showLibrary(content); configMessage(`Modèle « ${next.name} » enregistré.`); }
    };
    content.replaceChildren(form);
    form.elements.name.focus();
  }

  /** Ce que le choix d'une équipe doit savoir du formulaire. Un texte modifié à la main compte aussi. */
  function request() {
    const draft = getDraft();
    const template = templateOf(draft);
    if (!template) return undefined;
    const { values, generated, edited, text } = currentPrompt(template, draft, getSpace());
    const lines = new Set(generated.split("\n"));
    return { template, values, ...(edited ? { text: text.split("\n").filter((line) => !lines.has(line)).join("\n") } : {}) };
  }

  return { show, prepare, showLibrary, request, templates, hasTemplate: (id) => templates().some((template) => template.id === id) };
}
