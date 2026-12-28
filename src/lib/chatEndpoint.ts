import { chat } from "@/data/portfolio";
import { withBase } from "./base";

/**
 * Where the chat widget sends questions.
 * - NEXT_PUBLIC_CHAT_API_URL set → that server, always.
 * - static export (GitHub Pages) → chat.apiUrl (src/data/portfolio.ts), since it has no server of its own;
 *   null if that is empty: the widget still shows, but replies that no server is connected yet.
 * - normal Next server (dev/Vercel) → this site's own /api/chat. Never chat.apiUrl: the live server refuses
 *   other origins such as localhost.
 * Only the URL is public; the Gemini key stays on the server.
 */
export function chatEndpoint(): string | null {
  const isStatic = process.env.NEXT_PUBLIC_STATIC_EXPORT === "1";
  const external = process.env.NEXT_PUBLIC_CHAT_API_URL || (isStatic ? chat.apiUrl : "");
  if (external) return `${external.replace(/\/$/, "")}/api/chat`;
  return isStatic ? null : withBase("/api/chat");
}
