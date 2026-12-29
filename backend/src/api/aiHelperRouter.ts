import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../database/connection';
import { formatApiError, requireAuth } from '../middleware/auth';

const router = Router();

const K = {
    enabled: 'settings:ai:enabled',
    key: 'settings:ai:key',
    provider: 'settings:ai:provider',
    model: 'settings:ai:model',
    baseUrl: 'settings:ai:base_url',
};

const SYSTEM_PROMPT = `You are "Helper", the friendly assistant built into a Minecraft server hosting panel (ptero-js, a Node.js edition of Pterodactyl).
Reply in the same language the user writes (Hindi/Hinglish/English). Keep answers short, step by step, and practical.
You only help with this panel and Minecraft server hosting. Never ask for or repeat passwords, API tokens or secret keys; tell people to paste secrets only into the panel's own pages.
Panel features you can explain:
- Dashboard lists servers. Open a server to use Console, Files, Databases, Schedules, Users, Backups, Network, Settings.
- Bottom coloured dock on a server page: Plugins (search and install from Modrinth), Assistant (Discord webhook notifications for start/stop), Players (whitelist and ops), Version (change Paper version).
- Free server: users with no server see a "+ Create Free Server" button on the dashboard (2 GB RAM, 150% CPU, 5 GB disk, one per user).
- Playit.gg page per server: install, start, claim the tunnel; the tunnel's Local Port on playit.gg must equal the server's port shown on the Playit page.
- Admin only: Settings, Browser (themes), Addresses (Cloudflare DNS names for servers), Allocations (ports), Servers, Users.
- Players join with the address shown on the server's Network page or the custom name like name.domain.
If you are not sure about something, say so and suggest what to check instead of guessing.`;

const limiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
        res.status(429).json(formatApiError(429, 'TooManyRequests', 'Thoda ruko, bahut zyada messages. 1 minute baad try karo.'));
    },
});

async function getSetting(key: string, fallback = ''): Promise<string> {
    const row = await db.queryOne<{ value: string }>('SELECT value FROM settings WHERE `key` = ?', [key]);
    return row ? String(row.value ?? '') : fallback;
}

interface ChatMsg {
    role: 'user' | 'assistant';
    content: string;
}

function cleanMessages(raw: unknown): ChatMsg[] {
    if (!Array.isArray(raw)) return [];
    const out: ChatMsg[] = [];
    for (const m of raw.slice(-10)) {
        const role = m?.role === 'assistant' ? 'assistant' : m?.role === 'user' ? 'user' : null;
        const content = typeof m?.content === 'string' ? m.content.trim().slice(0, 2000) : '';
        if (role && content) out.push({ role, content });
    }
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
}

/** Built-in help used when no AI key is configured (or the AI call fails). */
const FAQ: Array<{ test: RegExp; answer: string }> = [
    {
        test: /free|फ्री|muft/i,
        answer:
            'Free server: dashboard par "+ Create Free Server" button dabao, naam aur version chuno. Milega 2 GB RAM, 150% CPU, 5 GB disk. Har user ko sirf ek. Button na dikhe to ya to tumhare paas pehle se server hai ya admin ne feature band kiya hai.',
    },
    {
        test: /plugin|mod\b/i,
        answer:
            'Plugin install: apna server kholo -> neeche coloured dock me "Plugins" dabao -> search karo (Enter dabao) -> Install. Install ke baad server Restart karo. Dock na dikhe to Admin -> Browser me Nebula theme Update/Activate karo.',
    },
    {
        test: /playit|tunnel|ip|address|connect|join|जुड़|कनेक्ट/i,
        answer:
            'Connect na ho raha ho to: 1) server Running ho. 2) Playit page par "local port" dekho (jaise 25568). 3) playit.gg par tunnel ka Local Port wahi karo (25565 nahi). 4) Minecraft me Playit wala address dalo, localhost nahi.',
    },
    {
        test: /version|paper|update|upgrade/i,
        answer:
            'Version badalna: server kholo -> dock me "Version" -> Paper ka version chuno -> Change. Pehle backup le lo, kyunki world purane version me wapas nahi jata.',
    },
    {
        test: /backup|restore/i,
        answer:
            'Backup: server ke Backups tab me Create Backup dabao. Poore panel ka daily auto backup admin VPS par scripts/install-auto-backup.sh se lagata hai.',
    },
    {
        test: /whitelist|op\b|player|ban/i,
        answer: 'Players: server kholo -> dock me "Players" -> whitelist ya op me naam daalo -> Add. Naam Minecraft username jaisa hi hona chahiye.',
    },
    {
        test: /discord|webhook|notification/i,
        answer: 'Discord alerts: dock me "Assistant" -> Discord webhook URL dalo -> events chuno (start/stop/restart) -> Save. Webhook URL sirf is page par dalo, kisi ko mat bhejo.',
    },
    {
        test: /console|command|start|stop|restart|crash/i,
        answer:
            'Server start/stop: Console tab me Start, Stop, Restart buttons hain. Crash ho raha ho to Console ka error dekho; zyada RAM ya galat Java/plugin aam wajah hai.',
    },
    {
        test: /file|upload|world|config/i,
        answer: 'Files tab me upload/edit/delete kar sakte ho. Bade world ke liye zip upload karke Unarchive karo.',
    },
];

function fallbackAnswer(text: string): string {
    for (const f of FAQ) {
        if (f.test.test(text)) return f.answer;
    }
    return 'Main in cheezon me madad kar sakta hoon: free server, plugin install, version badalna, Playit/IP connect, backup, players (whitelist/op), Discord alerts. Apna sawal thoda aur batao, jaise "plugin kaise install karu?".';
}

async function askAnthropic(key: string, model: string, messages: ChatMsg[], system: string): Promise<string> {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: 600, system, messages }),
        signal: AbortSignal.timeout(25000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
    const text = (json?.content || []).filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n').trim();
    if (!text) throw new Error('Empty AI response');
    return text;
}

async function askOpenAiCompatible(baseUrl: string, key: string, model: string, messages: ChatMsg[], system: string): Promise<string> {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: 600, messages: [{ role: 'system', content: system }, ...messages] }),
        signal: AbortSignal.timeout(25000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
    const text = String(json?.choices?.[0]?.message?.content || '').trim();
    if (!text) throw new Error('Empty AI response');
    return text;
}

router.get('/api/ai-helper/status', requireAuth, async (_req: Request, res: Response) => {
    const enabled = (await getSetting(K.enabled, '1')) !== '0';
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enabled, ai: Boolean(await getSetting(K.key)) });
});

router.post('/api/ai-helper/chat', requireAuth, limiter, async (req: Request, res: Response) => {
    if ((await getSetting(K.enabled, '1')) === '0') {
        res.status(403).json(formatApiError(403, 'Disabled', 'AI helper admin ne band kiya hai.'));
        return;
    }
    const messages = cleanMessages(req.body?.messages);
    if (!messages.length) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Message khaali hai.'));
        return;
    }
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')!.content;

    const key = await getSetting(K.key);
    if (!key) {
        res.json({ reply: fallbackAnswer(lastUser), mode: 'builtin' });
        return;
    }

    const provider = (await getSetting(K.provider, 'anthropic')) === 'openai' ? 'openai' : 'anthropic';
    const model = (await getSetting(K.model)) || (provider === 'anthropic' ? 'claude-haiku-5-5' : 'gpt-4o-mini');
    const page = String(req.body?.page || '').slice(0, 120).replace(/[^\w\/.\-]/g, '');
    const system = `${SYSTEM_PROMPT}\nUser is on page: ${page || 'unknown'}. User is ${req.user?.root_admin ? 'an admin' : 'a normal user'}.`;

    try {
        let reply: string;
        if (provider === 'anthropic') {
            reply = await askAnthropic(key, model, messages, system);
        } else {
            const base = (await getSetting(K.baseUrl)) || 'https://api.openai.com/v1';
            if (!/^https:\/\//i.test(base)) throw new Error('Base URL must start with https://');
            reply = await askOpenAiCompatible(base, key, model, messages, system);
        }
        res.json({ reply: reply.slice(0, 4000), mode: 'ai' });
    } catch (err: any) {
        // Never leak the key; fall back to built-in help so the helper still answers.
        res.json({ reply: fallbackAnswer(lastUser), mode: 'builtin', note: 'AI abhi available nahi (admin Settings me key/model check kare).' });
    }
});

export default router;
