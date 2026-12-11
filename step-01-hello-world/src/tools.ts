import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("The name of the person to greet."),
});

const greetOutputSchema = z.object({
  greeting: z.string().describe("The friendly greeting message."),
  name: z.string().describe("The trimmed name that was greeted."),
});

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .max(100, "Timezone must be 100 characters or fewer.")
    .optional()
    .describe(
      "Optional IANA timezone name (e.g. 'Asia/Karachi', 'America/New_York', 'Europe/London'). Defaults to 'UTC'."
    ),
});

const getTimeOutputSchema = z.object({
  timezone: z.string().describe("The IANA timezone used to format the time."),
  formattedTime: z
    .string()
    .describe("Human-readable date and time in the requested timezone."),
  isoUtc: z.string().describe("Current UTC timestamp in ISO-8601 format."),
});

/**
 * Format a Date in a validated IANA timezone, returning null when the timezone is invalid.
 */
function formatTimeInTimezone(now: Date, timezone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "long",
    }).format(now);
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
}

/**
 * Register step-01 tools on a fresh per-request McpServer instance.
 */
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Return a friendly greeting for the given person's name. Use this when the user asks to greet or say hello to someone. Do not use this for time or timezone questions; use get_time instead.",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
      annotations: {
        title: "Greet",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's remote MCP server on Cloudflare Workers.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    }
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time, optionally formatted for a specific IANA timezone such as 'Asia/Karachi', 'America/New_York', or 'UTC'. Defaults to 'UTC' when timezone is omitted. Do not use this for greetings; use greet instead.",
      inputSchema: getTimeInputSchema,
      outputSchema: getTimeOutputSchema,
      annotations: {
        title: "Get Current Time",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const resolvedTimezone = timezone ?? "UTC";
      const now = new Date();
      const formattedTime = formatTimeInTimezone(now, resolvedTimezone);

      if (formattedTime === null) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${resolvedTimezone}". Provide a valid IANA timezone such as "UTC", "Asia/Karachi", or "America/New_York", or omit timezone to default to UTC.`,
            },
          ],
        };
      }

      const isoUtc = now.toISOString();
      const summary = `Current time in ${resolvedTimezone}: ${formattedTime} (UTC: ${isoUtc})`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          timezone: resolvedTimezone,
          formattedTime,
          isoUtc,
        },
      };
    }
  );
}
