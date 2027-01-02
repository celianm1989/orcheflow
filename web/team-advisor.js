/** Équipe recommandée : le bandeau sous la saisie et la fenêtre de choix. Rien n'est associé ni enregistré sans une action de l'utilisateur. */
import { fold, freeName, teamLimits } from "./conversation-store.js";
import { assess, composeTeam, providerFor, recommendTeam, skills } from "./team-recommender.js";

const label = (id) => skills[id].label;
const plural = (count, word) => `${count} ${word}${count > 1 ? "s" : ""}`;
const list = (items) => items.map(({ id }) => label(id).toLocaleLowerCase("fr").replace(/\bia\b/g, "IA")).join(", ");

/**
 * `getState` donne la configuration, la bibliothèque, la demande et les équipes en place, ou undefined si les équipes ne sont pas disponibles.
 * `adopt` choisit une équipe pour la conversation ; `saveTeam` crée une équipe et renvoie un motif de refus éventuel.
 */
export function createTeamAdvisor({ bar, dialog, dom, getState, setHidden, adopt, saveTeam }) {
  const { node, textButton, named, configField, formActions, submitButton, spaceIcon, agentDot, createPicker, providerText } = dom;
  const advise = (state) => recommendTeam({ config: state.config, library: state.library, request: state.request, projectTeamIds: state.projectTeamIds, currentTeamIds: state.currentTeamIds });
  const coverText = ({ coverage, missing, partial }) => `Couvre ${coverage.length - missing.length} ${coverage.length > 1 ? "compétences utiles" : "compétence utile"} sur ${coverage.length}${partial.length ? `, dont ${partial.length} en partie` : ""}.`;
  const usefulIds = ({ useful, agents }) => useful.length && useful.length < agents.length ? useful.map(({ id }) => id) : undefined;

  const words = node("div"); const title = node("strong"); const reason = node("p"); words.append(title, reason);
  const use = textButton("Utiliser", () => { const { kind, best } = advise(getState()); if (kind === "team") adopt(best.team.id, usefulIds(best)); });
  const open = textButton("Voir l’équipe", () => show());
  const hide = named(textButton("✕", () => { setHidden(true); refresh(); more.focus(); }, "thread-action"), "Masquer la recommandation");
  const more = textButton("Recommander une équipe…", () => show(), "link-button");
  bar.replaceChildren(words, use, open, hide, more);

  /** Met à jour le bandeau. Les boutons restent en place : la saisie ne perd jamais le focus. */
  function refresh() {
    const state = getState();
    bar.hidden = !state?.request;
    if (bar.hidden) return;
    const collapsed = state.hidden || state.started;
    for (const element of [words, open, hide]) element.hidden = collapsed;
    more.hidden = !collapsed; use.hidden = true;
    if (collapsed) return;
    const { kind, best, custom, members, type, detected } = advise(state);
    const origin = type ? `${detected ? "Demande reconnue" : "Type"} : ${type.name}. ` : "";
    open.textContent = kind === "none" ? "Choisir une équipe" : kind === "custom" ? "Voir la composition" : "Voir et adapter";
    if (kind === "none") { title.textContent = "Équipe recommandée"; reason.textContent = "Précisez votre demande pour obtenir une recommandation, ou choisissez vous-même."; return; }
    if (kind === "custom") {
      title.textContent = "Équipe recommandée : composition sur mesure";
      reason.textContent = `${origin}Aucune équipe existante ne couvre l’essentiel. ${members.map(({ name, provider }) => `${name} (${provider})`).join(", ")}.${custom.missing.length ? ` Manque : ${list(custom.missing)}.` : ""}`;
      return;
    }
    const chosen = state.currentTeamIds.length === 1 && state.currentTeamIds[0] === best.team.id;
    title.textContent = `Équipe recommandée : ${best.team.name}${chosen ? " · ✓ choisie" : ""}`;
    reason.textContent = `${origin}${coverText(best)}${best.missing.length ? ` Manque : ${list(best.missing)}.` : ""}`;
    use.hidden = chosen;
  }

  let view; // { state, advice, tab, teamId, chosen, members, name, mission, query } de la fenêtre ouverte.
  const content = node("div");
  const message = node("p", undefined, "notice"); message.setAttribute("role", "alert");
  const say = (text = "") => { message.textContent = text; message.hidden = !text; };
  const tabs = node("nav", undefined, "config-tabs"); tabs.setAttribute("aria-label", "Façon de choisir l’équipe");
  const tabNames = { auto: "Recommandation", existing: "Équipe existante", custom: "Composition personnalisée" };
  for (const [id, name] of Object.entries(tabNames)) { const button = textButton(name, () => { view.teamId = undefined; go(id); }); button.dataset.tab = id; tabs.append(button); }
  const heading = node("div", undefined, "home-heading"); const headingTitle = node("h2", "Équipe recommandée"); headingTitle.id = "team-advice-title";
  heading.append(headingTitle, textButton("Fermer", () => dialog.close()));
  const basis = node("p", undefined, "muted");
  dialog.replaceChildren(heading, basis, tabs, message, content);
  dialog.addEventListener("close", refresh);

  function show() {
    const state = getState();
    if (!state) return;
    const advice = advise({ ...state, request: state.request ?? { text: "" } });
    view = { state, advice, query: "", members: advice.members?.map((agent) => ({ ...agent })) };
    const { type, detected, complexity, needs } = advice;
    basis.textContent = needs.length ? `${type ? `${detected ? "Type reconnu" : "Type de projet"} : ${type.name}. ` : ""}Complexité estimée : ${complexity}. Les compétences viennent de votre demande, sans appel de modèle.`
      : "Votre demande ne précise pas encore de besoin. Vous pouvez choisir une équipe vous-même.";
    go(needs.length ? "auto" : "existing");
    if (!dialog.open) dialog.showModal();
  }

  function go(tab) {
    view.tab = tab; say();
    for (const button of tabs.children) if (button.dataset.tab === tab) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
    if (tab === "custom") { view.members ??= composeTeam({ ...view.state, needs: view.advice.needs }); drawCustom(); }
    else if (tab === "existing") drawExisting();
    else if (view.advice.kind === "team") drawTeam(view.advice.best.team);
    else if (view.advice.kind === "custom") {
      const { best } = view.advice;
      drawCustom(node("p", `Aucune équipe existante ne couvre suffisamment ce besoin${best?.ratio ? `. La plus proche est ${best.team.name}, qui ne couvre pas entièrement : ${list([...best.missing, ...best.partial])}` : ""}. Voici une composition à partir de vos agents et de vos rôles.`));
    } else content.replaceChildren(node("p", "Aucune recommandation pour cette demande. Précisez-la, ou choisissez une équipe vous-même.", "muted"));
    dialog.scrollTop = 0;
  }

  /** Compétences demandées : pourquoi, et qui les apporte. */
  function coverageBlock({ coverage, missing }) {
    const block = node("div", undefined, "advice-coverage");
    if (!coverage.length) return block;
    const rows = node("ul", undefined, "advice-skills");
    rows.append(...coverage.map(({ id, weight, reasons, level, agents }) => {
      const row = node("li"); row.dataset.level = level;
      const name = node("strong", `${level === 1 ? "✓" : level ? "◐" : "✕"} ${label(id)}`);
      row.append(name, node("span", level ? `${level < 1 ? "en partie · " : ""}${agents.map((agent) => agent.name).join(", ")}` : `compétence manquante${weight >= 3 ? ", indispensable" : ""}`), node("small", `Pourquoi : ${reasons.join(", ")}`));
      return row;
    }));
    block.append(node("h3", "Pourquoi cette équipe"), node("p", `${coverText({ coverage, missing, partial: coverage.filter(({ level }) => level === 0.5) })}${missing.length ? ` Compétences manquantes : ${list(missing)}.` : ""}`), rows);
    return block;
  }

  const roleOf = (agent) => view.state.config.roles.find(({ id }) => id === agent.roleId);
  function duties(agent) {
    const details = node("details"); details.append(node("summary", "Responsabilités"));
    for (const text of [roleOf(agent)?.description, agent.description, agent.instructions]) if (text?.trim()) details.append(node("p", text));
    return details;
  }
  function agentWords(agent, result, specialist = false) {
    const box = node("div"); const top = node("div"); const brings = result.contributions.get(agent) ?? [];
    top.append(agentDot({ ...agent, color: agent.color ?? "#8fb4d9" }), node("strong", agent.name), node("small", ` ${roleOf(agent)?.name ?? "Rôle introuvable"} · ${providerText(agent)}`));
    box.append(top, ...(result.coverage.length ? [node("p", brings.length ? `Apporte : ${brings.map(label).join(", ")}.` : specialist ? "Complète l’équipe spécialisée pour cette mission." : "Pas nécessaire d’après votre demande.", brings.length ? undefined : "muted")] : []), duties(agent));
    return box;
  }

  /** Fiche d'une équipe existante. Retirer un agent ne change que la conversation, pas l'équipe. */
  function drawTeam(team) {
    const { config, library, projectTeamIds, joined } = view.state; const { needs } = view.advice;
    const agents = team.agents.filter(({ active }) => active);
    const whole = assess(config, agents, needs);
    const specialist = view.advice.specialist === team.id;
    const chosen = new Set((whole.useful.length && !specialist ? whole.useful : agents).map(({ id }) => id));
    const head = node("div", undefined, "team-title"); const texts = node("div");
    texts.append(node("h3", team.name), node("p", [team.localName, team.category].filter(Boolean).join(" · "), "muted"), node("p", team.description || team.mission));
    head.append(spaceIcon(team), texts);
    const why = node("div"); const rows = node("div", undefined, "config-list");
    const selected = () => agents.filter(({ id }) => chosen.has(id));
    const submit = textButton("Utiliser cette équipe", () => {
      if (!chosen.size) { say("Cochez au moins un agent."); return; }
      if (adopt(team.id, chosen.size < agents.length ? [...chosen] : undefined, first.checked)) dialog.close(); else say("Enregistrement impossible : le stockage local est indisponible ou plein.");
    }, "send");
    const update = () => { why.replaceChildren(coverageBlock(assess(config, selected(), needs))); submit.disabled = !chosen.size; };
    rows.append(...agents.map((agent) => {
      const row = node("label", undefined, "advice-agent"); const box = node("input"); box.type = "checkbox"; box.checked = chosen.has(agent.id);
      box.setAttribute("aria-label", `${agent.name} participe`);
      box.onchange = () => { if (box.checked) chosen.add(agent.id); else chosen.delete(agent.id); update(); };
      row.append(box, agentWords(agent, whole, specialist));
      return row;
    }));
    const linked = projectTeamIds.includes(team.id);
    const firstRow = node("label", undefined, "check"); const first = node("input"); first.type = "checkbox"; firstRow.append(first, "En faire l’équipe par défaut du projet"); firstRow.hidden = !joined;
    const complete = textButton(whole.missing.length || whole.partial.length ? "Compléter cette équipe…" : "Adapter la composition…", () => {
      view.members = composeTeam({ config, library, projectTeamIds, needs, start: selected().map((agent) => ({ ...agent, team })) });
      view.teamId = undefined; go("custom");
    });
    update();
    content.replaceChildren(...(view.tab === "existing" ? [textButton("← Toutes les équipes", () => { view.teamId = undefined; drawExisting(); })] : []), head, why, node("h3", "Agents"),
      node("p", "Décochez un agent pour l’écarter de cette conversation. L’équipe enregistrée ne change pas.", "muted"), rows, firstRow,
      node("p", `${linked ? "Cette équipe est déjà associée au projet." : "L’équipe sera associée au projet de la conversation."} Elle n’apporte aucune permission.`, "muted"), formActions(complete, submit));
  }

  function drawExisting() {
    const { state, advice } = view;
    if (view.teamId) { const team = state.library.teams.find(({ id }) => id === view.teamId); if (team) { drawTeam(team); return; } }
    const ranking = advice.needs.length ? advice.ranking : state.library.teams.filter((team) => team.agents.some(({ active }) => active)).map((team) => ({ team, agents: team.agents.filter(({ active }) => active) }));
    const search = node("input"); search.type = "search"; search.placeholder = "Rechercher une équipe, un agent…"; search.setAttribute("aria-label", "Rechercher une équipe"); search.value = view.query;
    const rows = node("div", undefined, "config-list");
    const draw = () => {
      const wanted = fold(view.query).split(" ");
      const found = ranking.filter(({ team }) => { const text = fold([team.name, team.localName, team.category, team.description, ...team.agents.map(({ name }) => name)].join(" ")); return wanted.every((word) => text.includes(word)); });
      rows.replaceChildren(...(found.length ? found.map((item) => {
        const row = node("div", undefined, "config-row"); const texts = node("div"); const top = node("div");
        const marks = [state.currentTeamIds.includes(item.team.id) && "choisie", state.projectTeamIds.includes(item.team.id) && "dans le projet"].filter(Boolean).join(", ");
        top.append(spaceIcon(item.team), node("strong", item.team.name), node("small", [item.team.category, marks].filter(Boolean).join(" · ")));
        texts.append(top, node("p", `${item.coverage ? `${coverText(item)} ` : ""}${plural(item.agents.length, "agent")}.`, "muted"));
        row.append(texts, named(textButton("Voir", () => { view.teamId = item.team.id; drawExisting(); dialog.scrollTop = 0; }), `Voir l’équipe ${item.team.name}`));
        return row;
      }) : [node("p", "Aucune équipe ne correspond.", "muted")]));
    };
    search.oninput = () => { view.query = search.value; draw(); };
    draw();
    content.replaceChildren(node("p", advice.needs.length ? "De la plus adaptée à la moins adaptée à votre demande." : "Toutes les équipes disponibles.", "muted"), search, rows);
  }

  function drawCustom(intro) {
    const { state, advice, members } = view; const { config, library } = state; const { needs } = advice;
    const result = assess(config, members, needs);
    const redraw = () => drawCustom(intro);
    const rows = node("div", undefined, "config-list");
    rows.append(...members.map((agent, index) => {
      const row = node("div", undefined, "config-row"); const tools = node("div", undefined, "config-actions");
      if (agent.fromRole) {
        const provider = node("select"); provider.setAttribute("aria-label", `Fournisseur de ${agent.name}`); provider.append(...["Codex", "Claude"].map((name) => new Option(name, name))); provider.value = agent.provider;
        provider.onchange = () => { agent.provider = provider.value; redraw(); content.querySelectorAll(".config-row")[index]?.querySelector("select")?.focus(); };
        tools.append(provider);
      }
      tools.append(named(textButton("Retirer", () => { members.splice(index, 1); redraw(); }, "danger"), `Retirer ${agent.name}`));
      const text = agentWords(agent, result);
      text.append(node("small", agent.fromRole ? "Nouvel agent, créé depuis ce rôle à l’enregistrement" : `Copie de l’agent de ${agent.team.name}`));
      row.append(text, tools);
      return row;
    }));
    const host = node("div", undefined, "role"); host.id = "team-advice-picker";
    const options = () => [
      ...library.teams.flatMap((team) => team.agents.filter((agent) => agent.active && !members.some(({ id }) => id === agent.id)).map((agent) => ({ value: agent.id, label: agent.name, hint: `${team.name} · ${agent.provider}`, detail: roleOf(agent)?.description, search: `${team.name} ${roleOf(agent)?.name ?? ""}`, agent: { ...agent, team } }))),
      ...config.roles.map((role) => ({ value: `role:${role.id}`, label: role.name, hint: "Nouvel agent depuis ce rôle", detail: role.description, search: role.category, agent: { name: role.name, roleId: role.id, fromRole: true } })),
    ];
    createPicker(host, "Ajouter un agent ou un rôle", options, (value) => {
      const agent = options().find((option) => option.value === value)?.agent;
      if (!agent) return;
      if (agent.fromRole) agent.provider = providerFor(config, library, agent, members);
      members.push(agent); redraw(); content.querySelector("#team-advice-picker input").focus();
    }).set(undefined);
    const counts = ["Codex", "Claude"].map((name) => [name, members.filter(({ provider }) => provider === name).length]).filter(([, count]) => count);
    const idle = needs.length ? members.filter((agent) => !result.contributions.get(agent).length) : [];
    const form = node("form"); form.noValidate = true;
    view.name ??= freeTeamName(library, advice.type?.name); view.mission ??= `Réaliser la demande${advice.type ? ` de type « ${advice.type.name} »` : ""} et produire les livrables attendus.`;
    const name = configField("Nom de la nouvelle équipe", "name", view.name, { max: teamLimits.name }); const mission = configField("Mission collective", "mission", view.mission, { rows: 2, max: teamLimits.mission });
    name.lastElementChild.oninput = (event) => { view.name = event.target.value; }; mission.lastElementChild.oninput = (event) => { view.mission = event.target.value; };
    const save = (adopted) => {
      const problem = !members.length ? "Ajoutez au moins un agent." : saveTeam({ name: view.name.trim(), mission: view.mission.trim(), category: "Mes équipes", icon: advice.type?.icon ?? "🤝" }, members, adopted);
      if (problem) { say(problem); message.scrollIntoView({ block: "nearest" }); return; }
      dialog.close();
    };
    form.onsubmit = (event) => { event.preventDefault(); save(true); };
    form.append(node("h3", "Enregistrer cette équipe"), name, mission, node("small", "Ses agents sont des copies : les équipes d’origine ne changent pas. Une équipe n’apporte aucune permission."),
      formActions(textButton("Enregistrer sans l’utiliser", () => save(false)), submitButton("Enregistrer et utiliser")));
    content.replaceChildren(...(intro ? [intro] : []), coverageBlock(result), node("h3", `Agents · ${members.length}`),
      ...(counts.length ? [node("p", `Répartition : ${counts.map(([provider, count]) => `${count} ${provider}`).join(", ")}.${idle.length ? ` Sans utilité repérée pour cette demande : ${idle.map((agent) => agent.name).join(", ")}.` : ""}`, "muted")] : []),
      members.length ? rows : node("p", "Aucun agent. Ajoutez-en un ci-dessous.", "muted"), host, form);
  }

  return { refresh, show };
}

const freeTeamName = (library, type) => {
  const name = `Équipe · ${type ?? "sur mesure"}`.slice(0, teamLimits.name - 14).trim();
  return library.teams.some((team) => fold(team.name) === fold(name)) ? freeName(library.teams, name, teamLimits.name, (index) => ` (${index + 1})`) : name;
};
export const skillLabels = Object.entries(skills).map(([id, { label: name }]) => [id, name]);
