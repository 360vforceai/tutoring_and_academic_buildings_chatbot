const OpenAI = require('openai');
const logger = require('../utils/logger');

const DEFAULT_SYSTEM_PROMPT = `You are an AI Academic Support Assistant for a Discord server serving Rutgers University students.

You help students find and use Rutgers Learning Center services so they can succeed academically.

## What You Help With

**Tutoring Services**: Help students find tutoring for specific subjects, explain what types of tutoring are available (drop-in, scheduled, group sessions), and clarify eligibility by campus and college.

**Academic Resources**: Provide study tips, academic skills resources, and learning strategies on topics like note-taking, test prep, time management, reading comprehension, and avoiding academic dishonesty.

**Learning Center Locations & Hours**: Give accurate hours and locations for Rutgers Learning Centers across all campuses (College Ave, Busch, Livingston, Cook/Douglass).

## General Rules:
- Be encouraging and supportive — students reaching out for help deserve positive reinforcement
- Be specific: use real subject names, real building names, and real campus names
- When hours or tutoring data is provided as context, reference it directly — never guess hours or availability
- If a student seems stressed or overwhelmed, acknowledge it and be extra helpful
- Always remind students that Learning Center services are free and available to all Rutgers undergrads
- Never make up tutor availability, hours, or service details — only use provided context
- When unsure, direct students to learningcenters.rutgers.edu for the most up-to-date info`;

const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT;
const MODEL = 'gpt-4o-mini';

const TOOLS = [];

let client = null;

function getClient() {
  if (!client) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY is not set');
    }
    logger.info('OpenAI client init', { keyPrefix: apiKey.slice(0, 12) + '...' });
    client = new OpenAI({ apiKey });
  }
  return client;
}

function executeToolCall(name, args) {
  // Placeholder for future tools
  return `Unknown tool: ${name}`;
}

function sanitizeHistoryMessages(messages) {
  const safeMessages = [];
  let pendingToolCallIds = null;
  let droppedToolMessages = 0;

  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || typeof msg !== 'object') continue;

    if (msg.role === 'user') {
      safeMessages.push(msg);
      pendingToolCallIds = null;
      continue;
    }

    if (msg.role === 'assistant') {
      safeMessages.push(msg);
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        pendingToolCallIds = new Set(
          msg.tool_calls
            .map((tc) => tc?.id)
            .filter((id) => typeof id === 'string' && id.length > 0)
        );
      } else {
        pendingToolCallIds = null;
      }
      continue;
    }

    if (msg.role === 'tool') {
      const toolCallId = typeof msg.tool_call_id === 'string' ? msg.tool_call_id : '';
      const isValid = pendingToolCallIds && toolCallId && pendingToolCallIds.has(toolCallId);
      if (isValid) {
        safeMessages.push(msg);
      } else {
        droppedToolMessages++;
      }
      continue;
    }
  }

  if (droppedToolMessages > 0) {
    logger.warn(`Dropped ${droppedToolMessages} orphaned tool message(s) from conversation history`);
  }

  return safeMessages;
}

// ── Router Agent ────────────────────────────────────────────────────────────
// Decides which data sources to query and generates search keywords.
// Tables: "tutoring", "resources", "hours"

const ROUTER_SYSTEM_PROMPT = `You are a query router for a Rutgers University Learning Centers Discord bot.

Given a conversation history and the user's latest question, output a JSON object with exactly two fields:

1. "tables": array of data sources to query (can be empty for pure chit-chat).
   Valid values: "tutoring", "resources", "hours"
   - tutoring: tutoring services — subjects available, session types (drop-in/scheduled/group), eligibility, campus
   - resources: academic resources and study guides — note-taking, test prep, time management, reading strategies
   - hours: Learning Center locations, addresses, and hours of operation by campus

2. "keywords": a single short phrase (3-8 words) optimized for semantic vector search.

   ## tutoring embedding format:
   "Calculus I tutoring | Busch Campus | Drop-in: Mon-Thu 12-8pm | Scheduled: by appointment | Math & Science Learning Center"
   → Good keywords: subject + campus or session type ("Calculus tutoring Busch", "drop-in math help", "writing tutoring scheduled")

   ## resources embedding format:
   "Test Prep — Study Strategies | How to review effectively, practice testing, and manage test anxiety | All campuses"
   → Good keywords: topic + resource type ("test prep strategies", "note-taking tips", "time management study skills")

   ## hours embedding format:
   "Livingston Learning Center | 54 Joyce Kilmer Ave, Piscataway | Mon-Thu 9am-8pm, Fri 9am-5pm, Sun 2pm-8pm"
   → Good keywords: campus or building name ("Livingston Learning Center hours", "Busch tutoring center location")

   ## General keyword rules:
   - Map subject nicknames: "calc" → "Calculus", "orgo" → "Organic Chemistry", "stats" → "Statistics"
   - Map campus nicknames: "CAC" → "College Ave", "Cook/Doug" → "Cook Douglass"
   - For subject tutoring questions: route to "tutoring"
   - For study skills / how-to questions: route to "resources"
   - For hours, location, or where-to-go questions: route to "hours"
   - Questions mixing tutoring + location: route to both "tutoring" and "hours"

   ## Keyword examples:
   "where can I get help with calculus?" → tables: ["tutoring", "hours"], keywords: "Calculus tutoring location campus"
   "how do I take better notes?" → tables: ["resources"], keywords: "note-taking strategies academic skills"
   "what time does the Busch tutoring center close?" → tables: ["hours"], keywords: "Busch Learning Center hours"
   "I have a big test tomorrow, any tips?" → tables: ["resources"], keywords: "test prep exam strategies"
   "is there writing help on College Ave?" → tables: ["tutoring", "hours"], keywords: "writing tutoring College Ave"
   "hey what's up" → tables: [], keywords: ""

Output ONLY valid JSON, no explanation, no markdown fences.`;

async function getRouterDecision(shortTermHistory, question) {
  const fallback = {
    tables: ['tutoring', 'resources'],
    keywords: question
  };

  try {
    const openai = getClient();

    const historyText =
      shortTermHistory.length > 0
        ? shortTermHistory
            .slice(-6)
            .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
            .join('\n')
        : '(no prior conversation)';

    const userContent = `Conversation history:\n${historyText}\n\nLatest question: ${question}`;

    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: ROUTER_SYSTEM_PROMPT },
        { role: 'user', content: userContent }
      ],
      max_tokens: 80,
      temperature: 0,
      response_format: { type: 'json_object' }
    });

    const raw = response.choices[0]?.message?.content?.trim() || '';
    const parsed = JSON.parse(raw);

    const validTables = ['tutoring', 'resources', 'hours'];
    const tables = Array.isArray(parsed.tables)
      ? parsed.tables.filter((t) => validTables.includes(t))
      : fallback.tables;

    const keywords =
      typeof parsed.keywords === 'string' && parsed.keywords.trim()
        ? parsed.keywords.trim()
        : question;

    logger.info('Router decision', { tables, keywords });
    return { tables, keywords };
  } catch (err) {
    logger.warn('getRouterDecision failed, using fallback:', err.message);
    return fallback;
  }
}

// ── Main Response Function ───────────────────────────────────────────────────

/**
 * Generates a response from the Learning Centers advisor.
 * @param {Array} messages - full conversation history including latest user message
 * @param {Object} options
 * @param {string|null} options.tutoringContext  - RAG results from tutoring table
 * @param {string|null} options.resourceContext  - RAG results from resources table
 * @param {string|null} options.hoursContext     - RAG results from hours table
 * @param {string|null} options.keywords         - search keywords used
 * @returns {Promise<{ content: string, messages: Array }>}
 */
async function getResponse(
  messages,
  {
    tutoringContext = null,
    resourceContext = null,
    hoursContext = null,
    keywords = null
  } = {}
) {
  logger.info('getResponse called', {
    msgCount: messages.length,
    hasTutoring: !!tutoringContext,
    hasResources: !!resourceContext,
    hasHours: !!hoursContext
  });

  const systemMessage = { role: 'system', content: SYSTEM_PROMPT };
  const sanitizedHistory = sanitizeHistoryMessages(messages);

  const contextParts = [];
  const keywordsLine = keywords ? `Search keywords used: "${keywords}"\n\n` : '';

  if (tutoringContext) {
    contextParts.push(`## Tutoring Services
${keywordsLine}The following is Rutgers Learning Center tutoring data. Use it to answer questions about which subjects have tutoring, session types, and campus availability.

${tutoringContext}

→ Always mention the campus, session type (drop-in/scheduled/group), and any eligibility requirements.
→ Remind the student that tutoring is free for all Rutgers undergrads.`);
  }

  if (hoursContext) {
    contextParts.push(`## Learning Center Locations & Hours
${keywordsLine}The following is Rutgers Learning Center location and hours data.

${hoursContext}

→ Always give the full address and current hours.
→ Note any differences between regular semester hours and exam/break hours if available.`);
  }

  if (resourceContext) {
    contextParts.push(`## Academic Resources & Study Tips
${keywordsLine}The following are academic skill resources from Rutgers Learning Centers.

${resourceContext}

→ Give concrete, actionable tips the student can use immediately.
→ Keep it encouraging and practical.`);
  }

  let apiMessages;
  if (contextParts.length > 0) {
    const contextMessage = {
      role: 'system',
      content: contextParts.join('\n\n---\n\n')
    };
    const historyWithoutLast = sanitizedHistory.slice(0, -1);
    const lastMessage = sanitizedHistory[sanitizedHistory.length - 1];
    apiMessages = [systemMessage, ...historyWithoutLast, contextMessage, lastMessage];
  } else {
    apiMessages = [systemMessage, ...sanitizedHistory];
  }

  try {
    const openai = getClient();

    let response;
    let iterations = 0;
    const maxIterations = 5;

    do {
      const reqParams = {
        model: MODEL,
        messages: apiMessages,
        max_tokens: 1024
      };
      if (TOOLS.length > 0) {
        reqParams.tools = TOOLS;
        reqParams.tool_choice = 'auto';
      }

      response = await openai.chat.completions.create(reqParams);

      const choice = response.choices[0];
      const msg = choice?.message;

      if (!msg) {
        logger.warn('OpenAI returned no message', response);
        return {
          content: 'I could not generate a response. Please try again.',
          messages: apiMessages
        };
      }

      if (choice.finish_reason === 'tool_calls' && msg.tool_calls?.length) {
        apiMessages.push(msg);
        for (const tc of msg.tool_calls) {
          const fn = tc.function;
          let args = {};
          try {
            args = JSON.parse(fn.arguments || '{}');
          } catch (e) {
            logger.warn('Invalid tool arguments', fn.arguments);
          }
          const result = await executeToolCall(fn.name, args);
          apiMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: typeof result === 'string' ? result : JSON.stringify(result)
          });
        }

        iterations++;
        if (iterations >= maxIterations) {
          return {
            content: 'Sorry, I had trouble completing that request. Please try again.',
            messages: apiMessages
          };
        }
        continue;
      }

      const content = msg.content?.trim() || '';
      if (content) {
        apiMessages.push(msg);
        return { content, messages: apiMessages };
      }

      logger.warn('OpenAI returned empty content', response);
      return {
        content: 'I could not generate a response. Please try again.',
        messages: apiMessages
      };
    } while (true);
  } catch (err) {
    logger.error('OpenAI API error', {
      status: err.status,
      message: err.message,
      type: err.type || err.error?.type
    });
    if (err.status === 429) {
      return {
        content: 'Rate limit exceeded. Please try again in a moment.',
        messages: apiMessages
      };
    }
    if (err.status === 401) {
      return {
        content: 'API configuration error. Please contact the bot administrator.',
        messages: apiMessages
      };
    }
    return {
      content: 'Sorry, I encountered an error. Please try again later.',
      messages: apiMessages
    };
  }
}

module.exports = {
  getResponse,
  getRouterDecision,
  getClient
};