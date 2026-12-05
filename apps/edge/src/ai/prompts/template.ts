/**
 * Fills `{{name}}` placeholders in a prompt template in a single pass, so inserted values are never
 * scanned again (a value that contains "{{x}}" stays as written). Throws when the template uses a
 * variable that was not given, or when a given variable is not used: both mean the template and its
 * caller have drifted apart, and a prompt must never go out with a placeholder left in it.
 */
export function fill(template: string, vars: Readonly<Record<string, string>>): string {
  const used = new Set<string>();
  const out = template.replace(/\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/g, (_match, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`prompt template: missing value for {{${name}}}`);
    used.add(name);
    return value;
  });
  for (const name of Object.keys(vars)) {
    if (!used.has(name)) throw new Error(`prompt template: unused value "${name}"`);
  }
  return out;
}
