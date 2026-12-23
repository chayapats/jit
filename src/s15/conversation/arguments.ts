type Schema = Record<string, unknown>;
const record = (value: unknown): value is Schema => !!value && typeof value === "object" && !Array.isArray(value);
const kind = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function accepts(type: unknown, value: unknown): boolean {
  return (Array.isArray(type) ? type : [type]).some(name => name === kind(value) || name === "integer" && Number.isInteger(value));
}

/** The shape that one argument needs, in words. */
function expected(schema: Schema): string {
  if (Array.isArray(schema.enum)) return "one of: " + schema.enum.slice(0, 24).map(value => typeof value === "string" ? value : JSON.stringify(value)).join(", ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const type = Array.isArray(schema.type) ? schema.type.join(" or ") : typeof schema.type === "string" ? schema.type : "a value of the described shape";
  const low = schema.minimum ?? schema.minLength ?? schema.minItems, high = schema.maximum ?? schema.maxLength ?? schema.maxItems;
  const unit = schema.type === "string" ? " characters" : schema.type === "array" ? " items" : "";
  const range = [low === undefined ? "" : "at least " + low, high === undefined ? "" : "at most " + high].filter(Boolean).join(" and ");
  return type + (range ? ", " + range + unit : "");
}

function find(schema: unknown, value: unknown, path: string, depth: number): string | null {
  if (!record(schema) || depth > 16) return null;
  const wrong = () => (path ? `Argument "${path}"` : "The arguments") + " must be " + (path ? expected(schema) : "a JSON object") + ".";
  if (schema.type !== undefined && !accepts(schema.type, value) || Array.isArray(schema.enum) && !schema.enum.some(option => same(option, value)) ||
      schema.const !== undefined && !same(schema.const, value)) return wrong();
  const size = typeof value === "string" ? [...value].length : Array.isArray(value) ? value.length : typeof value === "number" ? value : null;
  const [low, high] = typeof value === "string" ? [schema.minLength, schema.maxLength] :
    Array.isArray(value) ? [schema.minItems, schema.maxItems] : [schema.minimum, schema.maximum];
  if (size !== null && (typeof low === "number" && size < low || typeof high === "number" && size > high)) return wrong();
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const problem = find(schema.items, item, `${path}[${index}]`, depth + 1);
      if (problem) return problem;
    }
  }
  if (record(value)) {
    const properties = record(schema.properties) ? schema.properties : {}, names = Object.keys(properties);
    const inside = (key: string) => path ? path + "." + key : key;
    const accepted = names.length ? " Accepted arguments: " + names.join(", ") + "." : " This tool takes no arguments.";
    for (const key of Object.keys(value)) if (!Object.hasOwn(properties, key) && schema.additionalProperties === false)
      return `Unknown argument ${JSON.stringify(inside(key).slice(0, 80))}.` + accepted;
    for (const key of Array.isArray(schema.required) ? schema.required : [])
      if (typeof key === "string" && !Object.hasOwn(value, key))
        return `Missing argument "${inside(key)}"` + (record(properties[key]) ? " (" + expected(properties[key]) + ")" : "") + "." + accepted;
    for (const key of names) if (Object.hasOwn(value, key)) {
      const problem = find(properties[key], value[key], inside(key), depth + 1);
      if (problem) return problem;
    }
  }
  for (const key of ["anyOf", "oneOf"]) {
    const options = schema[key];
    if (!Array.isArray(options) || options.some(option => !find(option, value, path, depth + 1))) continue;
    // One branch per kind of call is common. The branch with the caller's own fixed fields explains the most.
    const near = record(value) && options.find(option => record(option) && record(option.properties) &&
      Object.entries(option.properties).some(([name, field]) => record(field) && field.const !== undefined && same(field.const, value[name])));
    return near ? find(near, value, path, depth + 1) : (path ? `Argument "${path}"` : "The arguments") + " must match one of the shapes in the input schema.";
  }
  for (const part of Array.isArray(schema.allOf) ? schema.allOf : []) {
    const problem = find(part, value, path, depth + 1);
    if (problem) return problem;
  }
  return null;
}

/**
 * Compare a model's tool arguments with the schema that it was given. Returns null when they fit, or one sentence that
 * names the wrong field and what fits. It never repeats a supplied value. This check gives no authority: the tool still
 * checks its own scope. Keywords outside this subset (`pattern`, `format`) are left to the tool.
 */
export function argumentProblem(schema: object, value: unknown): string | null { return find({ type: "object", ...schema }, value, "", 0); }
