/**
 * Pine script lookup and input extraction.
 *
 * Scripts come from the account's own saved list, so this works for whoever is
 * authenticated rather than depending on a checked-in strategy list.
 *
 * The important part is input extraction. A strategy alert carries the script's
 * inputs as a positional `in_0`, `in_1`… map. Getting that wrong produces an alert
 * that is created successfully and then never fires, so the values are read from the
 * script's own compiled defaults via pine-facade/translate.
 */
import { getPine } from './http.js';

/** Every Pine script saved on the authenticated account. */
export async function listSavedScripts(auth) {
  const scripts = await getPine(auth, '/pine-facade/list?filter=saved');
  return (Array.isArray(scripts) ? scripts : []).map((s) => ({
    pine_id: s.scriptIdPart ?? null,
    version: s.version ?? null,
    name: s.scriptName ?? null,
    title: s.scriptTitle ?? null,
    kind: s.extra?.kind ?? null,
    is_strategy: s.extra?.kind === 'strategy',
    modified: s.modified ?? null,
  }));
}

/** Match a saved script by exact name or title, then by case-insensitive substring. */
export function findScript(scripts, ref) {
  if (!ref) return null;
  const needle = String(ref).toLowerCase();

  return (
    scripts.find((s) => s.pine_id === ref) ??
    scripts.find((s) => s.name === ref || s.title === ref) ??
    scripts.find((s) => s.name?.toLowerCase() === needle || s.title?.toLowerCase() === needle) ??
    scripts.find(
      (s) => s.name?.toLowerCase().includes(needle) || s.title?.toLowerCase().includes(needle)
    ) ??
    null
  );
}

/**
 * Compile a script and read its default input values.
 * Returns the `in_N` map that create_alert expects.
 */
export async function fetchDefaultInputs(auth, pineId, version) {
  const data = await getPine(
    auth,
    `/pine-facade/translate/${encodeURIComponent(pineId)}/${encodeURIComponent(String(version))}`
  );
  return buildInputs(data);
}

/**
 * Extract the alert input map from a translate response.
 *
 * The response nests the useful part at `result.metaInfo`, and `defaults.inputs`
 * there is already keyed exactly as the alert payload needs (`in_0`, `in_1`, …
 * plus `__profile`). It is used verbatim.
 *
 * Do not rebuild this map by walking `metaInfo.inputs` positionally. That array
 * begins with four hidden internal entries (`text`, `pineId`, `pineVersion`,
 * `pineFeatures`), so index N is not `in_N`, and index 0 is the compiled script
 * blob. An alert built that way is accepted by the API and then never fires.
 */
export function buildInputs(translate) {
  const meta = translate?.result?.metaInfo ?? translate?.metaInfo ?? translate?.meta_info ?? {};
  const defaults = meta.defaults?.inputs;

  if (!defaults || typeof defaults !== 'object' || !Object.keys(defaults).length) {
    throw new Error(
      'Could not read default inputs from the Pine translate response. The script may ' +
        'have failed to compile on TradingView, or its metadata shape is unexpected. ' +
        'Open it in the Pine editor and confirm it compiles.'
    );
  }

  const inputs = { ...defaults };

  // Prefer the script's own declared feature set over a generic one.
  const declared = Array.isArray(meta.inputs)
    ? meta.inputs.find((i) => i?.id === 'pineFeatures')?.defval
    : null;
  inputs.pineFeatures = declared || JSON.stringify({ strategy: 1, plot: 1, ta: 1 });
  if (!('__profile' in inputs)) inputs.__profile = false;

  return inputs;
}

/**
 * Merge caller overrides over the script defaults.
 * Accepts either positional keys (`in_3`) or a plain index (`3`).
 */
export function applyInputOverrides(inputs, overrides) {
  if (!overrides || typeof overrides !== 'object') return inputs;
  const merged = { ...inputs };
  for (const [key, value] of Object.entries(overrides)) {
    const normalised = /^\d+$/.test(key) ? `in_${key}` : key;
    if (!(normalised in merged)) {
      throw new Error(
        `Input "${normalised}" does not exist on this script. Available: ` +
          `${Object.keys(merged).filter((k) => k.startsWith('in_')).join(', ') || '(none)'}`
      );
    }
    merged[normalised] = value;
  }
  return merged;
}

/** Leading numeric inputs, used to label the alert so variants are distinguishable. */
export function formatInputSummary(inputs) {
  const vals = [];
  for (let i = 0; i < 32; i += 1) {
    const key = `in_${i}`;
    if (!(key in inputs)) break;
    const v = inputs[key];
    if (typeof v !== 'number') break;
    vals.push(v);
  }
  return vals.join(', ');
}
