import axios from "axios";

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GROQ_KEY = process.env.GROQ_API_KEY;

const TIMEOUT = Number(process.env.AI_TIMEOUT || 15000);

/* ---------------- Gemini ---------------- */

async function callGemini(prompt) {
  const response = await axios.post(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`,
    {
      contents: [
        {
          parts: [
            {
              text: prompt,
            },
          ],
        },
      ],
    },
    {
      timeout: TIMEOUT,
    }
  );

  return (
    response.data?.candidates?.[0]?.content?.parts?.[0]?.text ??
    ""
  );
}

/* ---------------- Groq ---------------- */

async function callGroq(prompt) {
  const response = await axios.post(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      model: "llama-3.3-70b-versatile",
      messages: [
        {
          role: "user",
          content: prompt,
        },
      ],
      temperature: 0.5,
      max_tokens: 200,
    },
    {
      timeout: TIMEOUT,
      headers: {
        Authorization: `Bearer ${GROQ_KEY}`,
        "Content-Type": "application/json",
      },
    }
  );

  return response.data.choices[0].message.content;
}

/* ---------------- Unified API ---------------- */

export async function callAI(prompt) {
  try {
    console.log("Using Gemini...");

    return await callGemini(prompt);
  } catch (err) {
    console.log("Gemini failed. Switching to Groq...");

    try {
      return await callGroq(prompt);
    } catch (groqError) {
      console.error("Both AI providers failed.");

      return null;
    }
  }
}