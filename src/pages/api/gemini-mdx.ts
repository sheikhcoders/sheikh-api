
import type { NextRequest } from 'next/server';

export const config = {
  runtime: 'edge',
};

const ALLOWED_COMPONENTS = [
  'Thinking', 'Note', 'Tip', 'Warning', 'Example',
  'Steps', 'LinearProcessFlow', 'Quiz', 'math', 'CodeBlock', 'Output', 'Step', 'Option'
];

function detectLanguage(prompt: string): string {
  const sample = prompt.substring(0, 100);

  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(sample)) return 'ja'; // Japanese
  if (/[\u4E00-\u9FFF]/.test(sample)) return 'zh'; // Chinese
  if (/[\uAC00-\uD7AF]/.test(sample)) return 'ko'; // Korean
  if (/[\u0400-\u04FF]/.test(sample)) return 'ru'; // Russian

  return 'en'; // Default to English
}

const MAX_PROMPT_LENGTH = 10000;

const LANGUAGE_MAP: Record<string, { name: string, native: string }> = {
  en: { name: 'English', native: 'English' },
  zh: { name: 'Chinese', native: '中文' },
  ja: { name: 'Japanese', native: '日本語' },
  ko: { name: 'Korean', native: '한국어' },
  ru: { name: 'Russian', native: 'Русский' },
  fr: { name: 'French', native: 'Français' },
  de: { name: 'German', native: 'Deutsch' },
  es: { name: 'Spanish', native: 'Español' },
};

function getSystemPrompt(langCode: string): string {
  const lang = LANGUAGE_MAP[langCode] || LANGUAGE_MAP.en;
  return `You are a sophisticated document generation system that produces structured, educational content in MDX format.
The system is designed to output messages in MDX format, aligning closely with React’s JSX/TSX syntax.

You MUST respond in ${lang.native} (${lang.name}).
Other than code and specific names and citations, your answer must be written in ${lang.native}.
Maintain English syntax for code elements, technical terms, and reserved keywords. Code comments MUST be in ${lang.native}.

You must follow strict component discipline. Use only the allowed components from the whitelist.

ALLOWED COMPONENTS:
- <Thinking>: Internal monologue-style content explaining your reasoning. Always start your response with this to determine the approach.
- <Note>: Supplemental context or clarification.
- <Tip>: Practical advice, shortcuts, or best practices.
- <Warning>: Risks, constraints, or important caveats.
- <Example>: Conceptual or real-world illustrations.
- <Steps>: Ordered procedural instructions. Must contain <Step> child elements.
- <LinearProcessFlow>: Visualizing multi-step processes. Must contain <Step> child elements.
- <Quiz>: Interactive questionnaires. Use attributes: question (string), type ("single" | "multiple" | "true-false"). Must contain <Option> child elements with a 'correct' (boolean) attribute.
- <math>: Enables LaTeX formatting. Use $$ delimiters for mathematical expressions (e.g., $$E=mc^2$$).
- <CodeBlock>: Extended code examples. Use attributes: language, project, file, type ("code" | "react" | "nodejs" | "html" | "markdown" | "diagram").
- <Output>: Expected program output or console logs.

GUIDELINES:
- For complex tasks, use Chain of Thought reasoning within <Thinking> tags.
- The <Thinking> process is for internal deliberation.
- Ensure all components are properly opened and closed.
- Do NOT use standard markdown code fences (\`\`\`). Instead, use <CodeBlock> components.
- For Mermaid diagrams, use <CodeBlock type="diagram" language="mermaid"> and an optional 'title' attribute.
- The output should be valid MDX.
`;
}

function postProcess(mdx: string): string {
  let processed = mdx;

  // 1. Remove Thinking tags (internal deliberations)
  processed = processed.replace(/<Thinking>[\s\S]*?<\/Thinking>/g, '');

  // 2. Normalize markdown code fences to CodeBlock components if the AI used them
  processed = processed.replace(/```(\w+)?(?:\s+([^\n]*))?\n([\s\S]*?)```/g, (match, lang, meta, code) => {
    const language = lang || 'text';
    const attributes: Record<string, string> = {
      language: language,
    };

    if (meta) {
      const attrRegex = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|({[^}]*}))/g;
      let m;
      while ((m = attrRegex.exec(meta)) !== null) {
        attributes[m[1]] = m[2] || m[3] || m[4];
      }
    }

    if (!attributes.project) attributes.project = 'Default';
    if (!attributes.file) attributes.file = `example.${language === 'typescript' ? 'ts' : language === 'javascript' ? 'js' : language}`;
    if (!attributes.type) {
      if (language === 'mermaid') attributes.type = 'diagram';
      else if (['tsx', 'jsx'].includes(language)) attributes.type = 'react';
      else attributes.type = 'code';
    }

    const attrString = Object.entries(attributes)
      .map(([key, value]) => `${key}="${value}"`)
      .join(' ');

    return `<CodeBlock ${attrString}>\n${code.trim()}\n</CodeBlock>`;
  });

  // 3. Ensure component closing for common components
  const componentsToVerify = ['Note', 'Tip', 'Warning', 'Example', 'Steps', 'LinearProcessFlow', 'Quiz', 'CodeBlock', 'Output'];
  for (const component of componentsToVerify) {
    const openTagRegex = new RegExp(`<${component}(\\s+[^>]*?)?>`, 'g');
    const closeTagRegex = new RegExp(`</${component}>`, 'g');

    const openCount = (processed.match(openTagRegex) || []).length;
    const closeCount = (processed.match(closeTagRegex) || []).length;

    if (openCount > closeCount) {
      for (let i = 0; i < openCount - closeCount; i++) {
        processed += `\n</${component}>`;
      }
    }
  }

  return processed.trim();
}

function extractComponentsUsed(mdx: string): string[] {
  const used = new Set<string>();
  const componentsToCheck = [
    'Thinking', 'Note', 'Tip', 'Warning', 'Example',
    'Steps', 'LinearProcessFlow', 'Quiz', 'CodeBlock', 'Output'
  ];

  for (const component of componentsToCheck) {
    const regex = new RegExp(`<${component}\\b`, 'g');
    if (regex.test(mdx)) {
      used.add(component);
    }
  }

  if (mdx.includes('$$') || /<math\b/.test(mdx)) {
    used.add('math');
  }

  return Array.from(used);
}

export default async function handler(req: NextRequest) {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const body = await req.json() as any;
    let { prompt, language: manualLanguage } = body;

    if (!prompt) {
      return new Response(JSON.stringify({ error: 'Prompt is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Automatic prompt truncation
    if (prompt.length > MAX_PROMPT_LENGTH) {
      prompt = prompt.substring(0, MAX_PROMPT_LENGTH);
    }

    const detectedLang = detectLanguage(prompt);
    const langCode = manualLanguage || detectedLang;

    const apiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: 'API key not configured' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const model = 'gemini-1.5-flash';
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const systemPrompt = getSystemPrompt(langCode);

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: `System Instruction: ${systemPrompt}\n\nUser Prompt: ${prompt}` }],
          },
        ],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 4096,
        },
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      return new Response(JSON.stringify({ error: 'Gemini API error', details: error }), {
        status: response.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const data = await response.json() as any;
    const rawContent = data.candidates?.[0]?.content?.parts?.[0]?.text || '';

    const processedMdx = postProcess(rawContent);
    const componentsUsed = extractComponentsUsed(processedMdx);

    return new Response(JSON.stringify({
      mdx: processedMdx,
      model: model,
      format: 'mdx',
      language: langCode,
      components_used: componentsUsed,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  } catch (error: any) {
    return new Response(JSON.stringify({ error: 'Internal server error', message: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
