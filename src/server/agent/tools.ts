import { asSchema, jsonSchema, type JSONSchema7, type Tool, type ToolSet } from 'ai';
import { readToolOutput } from '../../shared/chat';
import { asData } from '../../shared/trust';
import { inWords } from './results';

/**
 * Our own model's copy of the MCP tools: shorter descriptions, looser inputs and shorter results. The
 * calls still go to the real tools, and the server still checks each one against the real schema, so
 * nothing gets less safe. Outside assistants never see this copy.
 */
export async function forModel<T extends ToolSet>(tools: T): Promise<T> {
  const copies = await Promise.all(
    Object.entries(tools).map(async ([name, tool]) => {
      const short = IN_SHORT[name];
      const schema = await asSchema(tool.inputSchema).jsonSchema;
      const toModelOutput: Tool['toModelOutput'] = (result) => {
        const { isError, data } = readToolOutput(result.output);
        const words = isError ? undefined : inWords(name, data);
        if (words !== undefined) return { type: 'text', value: words };
        const asSaid = tool.toModelOutput?.(result) ?? { type: 'json' as const, value: result.output };
        return 'then' in asSaid ? asSaid.then(withoutTags) : withoutTags(asSaid);
      };
      const copy = {
        ...tool,
        ...(short && { description: short.about }),
        inputSchema: jsonSchema(loosen(schema, short?.fields, short?.always)),
        toModelOutput,
      };
      return [name, copy] as const;
    }),
  );
  return Object.fromEntries(copies) as T;
}

/**
 * A refusal, or a result this code does not know, reaches the model as the server said it. It may name a dish,
 * and a name must not bring a tag along, or anything invisible. The signs become words, not spaces, because
 * "expected number to be <=50" still has to say what it said.
 */
function withoutTags<T>(value: T): T {
  if (typeof value === 'string') return asData(value.replace(/[<>]=?/g, (sign) => SPELLED_OUT[sign]!), Infinity) as T;
  if (Array.isArray(value)) return value.map((item) => withoutTags(item)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, field]) => [withoutTags(name), withoutTags(field)])) as T;
}

const SPELLED_OUT: Record<string, string> = { '<=': ' at most ', '>=': ' at least ', '<': ' below ', '>': ' above ' };

/**
 * The tools are sent with every request and count towards the provider's limits each time, so here they
 * get a few words, not the full manual the MCP server gives to outside assistants. How to use them
 * together is in GENIE_PROMPT. Fields left out here are not offered to the model. A tool left out here
 * keeps the server's own description.
 *
 * `always` names fields that our model has to fill in, though the server does not ask for them.
 */
const IN_SHORT: Record<string, { about: string; fields: Record<string, string>; always?: string[] }> = {
  search_restaurants: {
    about: 'Find dishes the user can order now. Diet, allergies, budget, city and opening hours are applied for you.',
    fields: {
      query: 'Only words for a dish, cuisine or restaurant, not for taste or price',
      max_price: 'Rupees for one dish',
      min_spice: '3 for "spicy", 4 for "very spicy"',
      // 1 for "mild" is in GENIE_PROMPT. Said once: its place here went to the dish name in add_to_cart.
      max_spice: '',
      max_eta_minutes: '',
      min_rating: 'Of the restaurant, 0 to 5',
      sort: 'rating, price or fastest',
      exclude_allergens: 'Allergies the user mentions, not dislikes',
      diet: 'veg, jain, eggetarian or nonveg. Only if stricter than the profile',
    },
  },
  get_menu: {
    about: 'The dishes of one restaurant.',
    fields: { restaurant_id: '', query: '', max_price: '', min_spice: '', max_spice: '' },
  },
  add_to_cart: {
    about: 'Add a dish, change how many, swap it, or remove it with quantity 0.',
    // The live model once sent the id of the line above the dish it meant, and a dessert went into the cart.
    // Now it says the name first, and the server refuses a name and an id that are two different dishes.
    always: ['dish'],
    fields: {
      dish: 'Its name, as written',
      dish_id: '',
      quantity: '',
      mode: 'add or set',
      replaces: 'Only for a swap: the dish_id to take out',
      start_new_cart: 'Empties the cart first. Only if the user agreed to that',
      exclude_allergens: '',
      diet: '',
    },
  },
  view_cart: { about: 'What is in the cart.', fields: {} },
  preview_order: {
    about: 'The step before ordering: checks the cart. Orders nothing.',
    fields: {
      max_total: 'Only if the user named a price in this chat: 300 for "under 300"',
      exclude_allergens: '',
      diet: '',
    },
  },
  place_order: {
    about: 'Places the order. Only after a clear yes.',
    fields: { confirmation_id: 'From <context>' },
  },
  track_order: { about: 'Where an order is now.', fields: { order_id: 'Leave out for the latest' } },
  cancel_order: { about: 'Cancels a placed order. Only if the user asks for it.', fields: { order_id: '' } },
};

/**
 * Groq checks each tool call against the schema the model was given and refuses the whole reply if it
 * does not fit. This model writes null for a filter it does not need, and sometimes "300" for 300. Our
 * MCP server tidies such slips (`lenient` in shared/schemas.ts), but the call has to reach it first. So
 * anything optional may also be null or text here, and lists of choices are only described.
 */
function loosen(schema: JSONSchema7, short?: Record<string, string>, always: string[] = []): JSONSchema7 {
  const required = new Set([...always, ...(schema.required ?? [])]);
  const given: Record<string, JSONSchema7 | boolean> = schema.properties ?? {};
  const properties = Object.entries(given)
    .filter(([name]) => !short || name in short || required.has(name))
    .map(([name, property]) => {
      if (typeof property === 'boolean') return [name, property];
      const choices = property.enum && `One of: ${property.enum.join(', ')}`;
      const description = short ? short[name] : [property.description, choices].filter(Boolean).join('. ');
      const type = required.has(name)
        ? property.type
        : [...new Set([property.type ?? [], 'string', 'null'].flat())];
      return [
        name,
        {
          type,
          ...(property.type === 'array' && { items: { type: 'string' } }),
          ...(description && { description }),
        },
      ];
    });
  return {
    type: 'object',
    properties: Object.fromEntries(properties),
    ...((schema.required || always.length > 0) && { required: [...required] }),
  };
}
