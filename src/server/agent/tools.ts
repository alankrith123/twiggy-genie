import { asSchema, jsonSchema, type JSONSchema7, type ToolSet } from 'ai';

/**
 * The model's copy of the MCP tools, with looser inputs.
 *
 * Groq checks each tool call against the schema the model was given and refuses the whole reply if it
 * does not fit. This model writes null for a filter it does not need, and sometimes "300" for 300. Our
 * MCP server tidies such slips (`lenient` in shared/schemas.ts), but the call has to reach it first. So
 * anything optional may also be null or text here, and lists of choices move into the description.
 *
 * Nothing gets less safe: the server still checks every call against the real schema.
 */
export async function forgiving<T extends ToolSet>(tools: T): Promise<T> {
  const loose = await Promise.all(
    Object.entries(tools).map(async ([name, tool]) => {
      const schema = await asSchema(tool.inputSchema).jsonSchema;
      return [name, { ...tool, inputSchema: jsonSchema(loosen(schema)) }] as const;
    }),
  );
  return Object.fromEntries(loose) as T;
}

function loosen(schema: JSONSchema7): JSONSchema7 {
  const required = new Set(schema.required);
  const given: Record<string, JSONSchema7 | boolean> = schema.properties ?? {};
  const properties = Object.entries(given).map(([name, property]) => {
    if (typeof property === 'boolean' || required.has(name)) return [name, property];
    const choices = property.enum && `One of: ${property.enum.join(', ')}`;
    return [
      name,
      {
        type: [...new Set([property.type ?? [], 'string', 'null'].flat())],
        ...(property.type === 'array' && { items: { type: 'string' } }),
        description: [property.description, choices].filter(Boolean).join('. '),
      },
    ];
  });
  return { ...schema, properties: Object.fromEntries(properties) };
}
