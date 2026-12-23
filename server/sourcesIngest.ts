import dns from "node:dns/promises";
import net from "node:net";
import AdmZip from "adm-zip";
import { resolveApSubject } from "./apClient.js";

export const MAX_SOURCE_CHARS = 28000;
export const MAX_UPLOAD_BYTES = 18 * 1024 * 1024;

const SUBJECT_KEYWORDS: Array<[string[], string, string]> = [
  [["ap bio", "biology", "cell signaling", "cellular respiration", "photosynthesis", "mitosis", "meiosis", "dna", "rna", "genetics", "evolution", "ecology", "enzyme"], "AP Biology", "ap-bio"],
  [["ap hug", "ap human", "human geo", "aphg", "migration", "population pyramid", "demographic transition", "urbanization", "cultural landscape", "political geography", "agriculture"], "AP Human Geography", "ap-hug"],
  [["ap csp", "computer science principles", "csp", "binary", "hexadecimal", "boolean", "algorithm", "internet protocol", "cybersecurity", "create task"], "AP Computer Science Principles", "ap-csp"],
  [["ap csa", "computer science a", "java", "arraylist", "polymorphism", "inheritance", "recursion"], "AP Computer Science A", "ap-csa"],
  [["geometry", "proof", "congruent", "triangle", "similarity", "circle", "chord", "tangent", "quadrilateral", "pythagorean", "sin", "cos"], "Geometry Adv", ""],
  [["algebra 2", "algebra ii", "polynomial", "logarithm", "rational function", "conic"], "Algebra II Adv", ""],
  [["algebra 1", "algebra i", "quadratic", "linear equation", "slope"], "Algebra I Adv", ""],
  [["ap precalc", "precalc", "pre-calc", "trigonometry", "polar", "parametric"], "AP Precalculus", "ap-precalc"],
  [["ap calc bc", "calc bc", "taylor series", "maclaurin"], "AP Calculus BC", "ap-calc-bc"],
  [["ap calc", "calculus", "derivative", "integral", "limits"], "AP Calculus AB", "ap-calc-ab"],
  [["ap stat", "statistics", "p-value", "chi-square", "confidence interval", "regression"], "AP Statistics", "ap-stats"],
  [["ap chem", "chemistry", "stoichiometry", "molarity", "equilibrium", "thermodynamics", "acid-base", "kinetics", "electrochemistry"], "AP Chemistry", "ap-chem"],
  [["ap physics", "physics", "kinematics", "newton", "momentum", "torque", "harmonic", "circuit"], "AP Physics 1", "ap-physics-1"],
  [["ap env", "apes", "environmental science", "biogeochemical", "biodiversity", "atmosphere"], "AP Environmental Science", "ap-env"],
  [["apush", "ap us hist", "u.s. history", "american history", "reconstruction", "new deal", "cold war"], "AP US History", "apush"],
  [["ap world", "whap", "world history", "silk road", "mongol", "ottoman", "industrial revolution"], "AP World History: Modern", "ap-world"],
  [["ap gov", "government", "federalist", "constitution", "supreme court", "congress"], "AP US Government and Politics", "ap-gov"],
  [["ap psych", "psychology", "neurotransmitter", "classical conditioning", "operant", "cognitive"], "AP Psychology", "ap-psych"],
  [["ap lang", "rhetorical", "synthesis essay", "argument essay"], "AP English Language and Composition", "ap-lang"],
  [["gt humanities", "humanities", "english 1", "english i", "essay", "literary", "shakespeare", "rhetoric", "poem"], "GT Humanities / English I Adv", ""],
  [["debate", "cross-examination", "lincoln-douglas", "public forum", "rebuttal", "affirmative", "negative"], "Debate I", ""],
  [["band", "percussion", "music theory", "rhythm", "scales"], "Band / Percussion", ""],
];

export function identifyThreadTopic(
  title: string,
  studentClasses?: Array<{ name?: string }>
): { detected_subject: string; detected_unit: string; ap_slug: string } {
  const raw = (title || "").trim();
  const low = raw.toLowerCase();
  let detectedSubject = "";
  let apSlug = "";

  const apHit = resolveApSubject(raw);
  if (apHit) {
    [apSlug, detectedSubject] = apHit;
  }

  if (!detectedSubject && studentClasses) {
    for (const c of studentClasses) {
      const cname = String(c.name || "").trim();
      const clean = cname.replace(/\s+S[12]\b.*$/i, "").trim();
      const tokens = clean
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(
          (t) =>
            t.length >= 3 && !["adv", "reg", "yr", "the", "and"].includes(t)
        );
      if (
        clean &&
        (low.includes(clean.toLowerCase()) ||
          (tokens.length >= 2 &&
            tokens.filter((t) => low.includes(t)).length >= 2))
      ) {
        detectedSubject = clean;
        const apFromCls = resolveApSubject(clean);
        if (apFromCls) apSlug = apFromCls[0];
        break;
      }
    }
  }

  if (!detectedSubject) {
    for (const [kws, subjName, slug] of SUBJECT_KEYWORDS) {
      if (kws.some((k) => low.includes(k))) {
        detectedSubject = subjName;
        apSlug = apSlug || slug;
        break;
      }
    }
  }

  const unitMatch = raw.match(
    /\b((?:unit|u|ch(?:apter)?|mod(?:ule)?|topic|lesson|section|period)\s*\d+(?:\.\d+)?(?:\s*[:\-–—]?\s*[a-z0-9 ,&/'()+]+)?)/i
  );
  let detectedUnit: string;
  if (unitMatch) {
    detectedUnit = unitMatch[1].replace(/^[\s:\-–—]+|[\s:\-–—]+$/g, "");
  } else {
    let remainder = raw;
    if (detectedSubject) {
      for (const piece of detectedSubject.split(/[\s/]+/)) {
        if (piece.length >= 3) {
          const esc = piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          remainder = remainder.replace(new RegExp(`\\b${esc}\\b`, "gi"), "");
        }
      }
      remainder = remainder.replace(
        /\b(?:ap|adv|honors|s1|s2|bio|hug|csp|csa|chem|psych|calc|stat|gov|lang|lit)\b/gi,
        ""
      );
    }
    remainder = remainder
      .replace(/^[\s:\-–—/|]+|[\s:\-–—/|]+$/g, "")
      .replace(/\s{2,}/g, " ");
    detectedUnit =
      remainder.length >= 3 ? remainder : raw || "General Study";
  }

  return {
    detected_subject: detectedSubject || "General Coursework",
    detected_unit: detectedUnit.slice(0, 140),
    ap_slug: apSlug,
  };
}

function isPrivateIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  if (ip === "::1" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) {
    return true;
  }
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

async function validatePublicHttpUrl(rawUrl: string): Promise<string> {
  const u = (rawUrl || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    throw new Error("Please enter a valid http:// or https:// URL.");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error("Please enter a valid http:// or https:// URL.");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    [
      "localhost",
      "127.0.0.1",
      "0.0.0.0",
      "::1",
      "metadata.google.internal",
    ].includes(host)
  ) {
    throw new Error("Private or internal URLs are not allowed.");
  }
  try {
    const resolved = await dns.lookup(host);
    if (isPrivateIp(resolved.address)) {
      throw new Error("Private or internal network hosts are not allowed.");
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("not allowed")) throw err;
    throw new Error(`Could not resolve host '${host}'.`);
  }
  return u;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripHtml(raw: string): string {
  let cleaned = raw.replace(
    /<(script|style|noscript|svg|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi,
    " "
  );
  cleaned = cleaned.replace(
    /<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/h[1-6]>|<\/tr>/gi,
    "\n"
  );
  cleaned = cleaned.replace(/<[^>]+>/g, " ");
  cleaned = decodeHtmlEntities(cleaned);
  const lines = cleaned
    .split(/\r?\n/)
    .map((ln) => ln.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return lines.join("\n").slice(0, MAX_SOURCE_CHARS);
}

function extractDocxText(buf: Buffer): string {
  const zip = new AdmZip(buf);
  const entry = zip.getEntry("word/document.xml");
  if (!entry) return "";
  const xml = entry.getData().toString("utf8");
  const paragraphs = xml
    .split(/<\/w:p>/i)
    .map((p) => {
      const matches = [...p.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/gi)];
      return decodeHtmlEntities(matches.map((m) => m[1]).join("")).trim();
    })
    .filter(Boolean);
  return paragraphs.join("\n").slice(0, MAX_SOURCE_CHARS);
}

function extractPptxText(buf: Buffer): string {
  const zip = new AdmZip(buf);
  const slideEntries = zip
    .getEntries()
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName))
    .sort((a, b) => {
      const na = Number(a.entryName.match(/(\d+)/)?.[1] || 0);
      const nb = Number(b.entryName.match(/(\d+)/)?.[1] || 0);
      return na - nb;
    });
  const slidesOut: string[] = [];
  slideEntries.slice(0, 100).forEach((entry, idx) => {
    const xml = entry.getData().toString("utf8");
    const matches = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)];
    const texts = matches
      .map((m) => decodeHtmlEntities(m[1]).trim())
      .filter(Boolean);
    if (texts.length > 0) {
      slidesOut.push(`[Slide ${idx + 1}]\n${texts.join(" ")}`);
    }
  });
  return slidesOut.join("\n\n").slice(0, MAX_SOURCE_CHARS);
}

function extractBasicPdfText(buf: Buffer): string {
  // Lightweight pure-JS PDF text extractor for uncompressed text streams
  const raw = buf.toString("latin1");
  const textRuns: string[] = [];
  const matches = raw.matchAll(/\(([^()\\]{3,200})\)\s*Tj/g);
  for (const m of matches) {
    const cleaned = m[1].replace(/[^\x20-\x7E\n]/g, " ").trim();
    if (cleaned) textRuns.push(cleaned);
    if (textRuns.join(" ").length >= MAX_SOURCE_CHARS) break;
  }
  return textRuns.join(" ").slice(0, MAX_SOURCE_CHARS);
}

export function extractUploadedFile(
  filename: string,
  data: Buffer,
  contentType = ""
): {
  title: string;
  source_type: string;
  mime_type: string;
  content: string;
  source_url?: string;
} {
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new Error("File exceeds the 18 MB limit.");
  }
  const name = (filename || "Uploaded File").trim();
  const ext = name.includes(".")
    ? "." + name.split(".").pop()!.toLowerCase()
    : "";
  const mime = (contentType || "").toLowerCase();

  if (ext === ".pdf" || mime.includes("pdf")) {
    const text = extractBasicPdfText(data);
    if (!text.trim()) {
      throw new Error(
        "Could not extract selectable text from this PDF. Try pasting key notes or a screenshot directly into the chat."
      );
    }
    return {
      title: name,
      source_type: "pdf",
      mime_type: "application/pdf",
      content: text,
    };
  }

  if (ext === ".docx" || mime.includes("wordprocessingml")) {
    const text = extractDocxText(data);
    if (!text.trim()) {
      throw new Error("Could not extract text from this Word (.docx) document.");
    }
    return {
      title: name,
      source_type: "docx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      content: text,
    };
  }

  if (ext === ".pptx" || mime.includes("presentationml")) {
    const text = extractPptxText(data);
    if (!text.trim()) {
      throw new Error(
        "Could not extract slide text from this PowerPoint (.pptx) file."
      );
    }
    return {
      title: name,
      source_type: "slides",
      mime_type:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      content: text,
    };
  }

  if (ext === ".html" || ext === ".htm" || mime.includes("text/html")) {
    return {
      title: name,
      source_type: "file",
      mime_type: "text/html",
      content: stripHtml(data.toString("utf8")),
    };
  }

  if (
    [".txt", ".md", ".csv", ".tsv", ".json", ".py", ".java", ".js", ".ts"].includes(
      ext
    ) ||
    mime.startsWith("text/")
  ) {
    const text = data.toString("utf8").trim().slice(0, MAX_SOURCE_CHARS);
    if (!text) throw new Error("Uploaded text file is empty.");
    return {
      title: name,
      source_type: "file",
      mime_type: mime || "text/plain",
      content: text,
    };
  }

  if (
    [".mp4", ".mov", ".webm", ".mp3", ".m4a", ".wav"].includes(ext) ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/")
  ) {
    const isVideo =
      mime.startsWith("video/") || [".mp4", ".mov", ".webm"].includes(ext);
    return {
      title: name,
      source_type: isVideo ? "video" : "audio",
      mime_type: mime,
      content: `[Attached media file: ${name} (${Math.floor(data.length / 1024)} KB). Add key timestamps or lecture notes to enrich study grounding.]`,
    };
  }

  throw new Error(
    `Unsupported file format '${ext || mime}'. Supported: PDF, DOCX, PPTX, TXT, MD, CSV, HTML, MP4/MP3/WAV.`
  );
}

function extractYoutubeId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be" || host === "www.youtu.be") {
      const vid = parsed.pathname.replace(/^\/+/, "").split("/")[0];
      return /^[A-Za-z0-9_-]{11}$/.test(vid) ? vid : null;
    }
    if (host.endsWith("youtube.com")) {
      const v = parsed.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const m = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch {
    return null;
  }
  return null;
}

export async function extractUrlSource(rawUrl: string) {
  const safeUrl = await validatePublicHttpUrl(rawUrl);
  const ytId = extractYoutubeId(safeUrl);
  if (ytId) {
    let title = `YouTube Video (${ytId})`;
    let author = "";
    let transcriptText = "";
    try {
      const oe = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`
      );
      if (oe.ok) {
        const oj = (await oe.json()) as Record<string, any>;
        title = String(oj.title || title).trim();
        author = String(oj.author_name || "").trim();
      }
    } catch {
      // ignore
    }

    try {
      const page = await fetch(`https://www.youtube.com/watch?v=${ytId}`, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        },
      });
      if (page.ok) {
        const html = await page.text();
        const mCaps = html.match(/"captionTracks"\s*:\s*(\[[\s\S]*?\])/);
        if (mCaps) {
          const tracks = JSON.parse(mCaps[1]) as Array<Record<string, any>>;
          const enTrack =
            tracks.find((t) => String(t.languageCode || "").startsWith("en")) ||
            tracks[0];
          if (enTrack?.baseUrl) {
            const capResp = await fetch(enTrack.baseUrl);
            if (capResp.ok) {
              const xml = await capResp.text();
              const segs = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi)]
                .map((m) => decodeHtmlEntities(m[1]).trim())
                .filter(Boolean);
              transcriptText = segs.join(" ");
            }
          }
        }
        if (!transcriptText) {
          const mDesc = html.match(
            /"shortDescription"\s*:\s*"((?:\\.|[^"\\])*)"/
          );
          if (mDesc) {
            const desc = JSON.parse(`"${mDesc[1]}"`);
            transcriptText = `Video Description:\n${desc}`;
          }
        }
      }
    } catch {
      // ignore
    }

    const header =
      `YouTube Video: ${title}` +
      (author ? ` (Channel: ${author})` : "") +
      `\nURL: ${safeUrl}\n\n`;
    const content = (
      transcriptText
        ? `${header}Transcript / Content:\n${transcriptText}`
        : `${header}Note: No public English captions were available on this video. You can paste key timestamps or notes alongside it.`
    ).slice(0, MAX_SOURCE_CHARS);

    return {
      title: title.slice(0, 120),
      source_type: "youtube",
      source_url: safeUrl,
      mime_type: "video/youtube",
      content,
    };
  }

  const resp = await fetch(safeUrl, {
    headers: {
      "User-Agent": "ScholarAim-StudyBot/1.0 (+https://scholaraim.app)",
    },
  });
  if (!resp.ok) {
    throw new Error(`Could not fetch webpage (HTTP ${resp.status}).`);
  }
  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("pdf") || safeUrl.toLowerCase().endsWith(".pdf")) {
    const buf = Buffer.from(await resp.arrayBuffer());
    const res = extractUploadedFile(
      safeUrl.split("/").pop() || "Document.pdf",
      buf,
      "application/pdf"
    );
    res.source_url = safeUrl;
    return res;
  }

  const rawHtml = await resp.text();
  const mTitle = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title =
    (mTitle
      ? decodeHtmlEntities(mTitle[1]).replace(/\s+/g, " ").trim()
      : "") ||
    new URL(safeUrl).hostname ||
    "Web Source";
  const bodyText = stripHtml(rawHtml);
  if (bodyText.length < 40) {
    throw new Error(
      "Could not extract readable text from that webpage (it may require sign-in or JavaScript)."
    );
  }
  return {
    title: title.slice(0, 120),
    source_type: "web",
    source_url: safeUrl,
    mime_type: "text/html",
    content: `Source URL: ${safeUrl}\n\n${bodyText}`.slice(0, MAX_SOURCE_CHARS),
  };
}

const SUPPORTED_DRIVE_MIMES = [
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.presentation",
  "application/vnd.google-apps.spreadsheet",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/markdown",
  "text/csv",
];

export async function listGoogleDriveFiles(
  accessToken: string,
  query = "",
  pageSize = 25
) {
  const tok = (accessToken || "").trim();
  if (!tok) throw new Error("Please sign in to Google Drive first.");
  const mimeClause = SUPPORTED_DRIVE_MIMES.map(
    (m) => `mimeType='${m}'`
  ).join(" or ");
  const qParts = ["trashed = false", `(${mimeClause})`];
  const cleanedQ = (query || "").replace(/'/g, "\\'").trim();
  if (cleanedQ) qParts.push(`name contains '${cleanedQ}'`);

  const qs = new URLSearchParams({
    q: qParts.join(" and "),
    pageSize: String(Math.max(1, Math.min(50, pageSize))),
    orderBy: "modifiedTime desc",
    fields: "files(id,name,mimeType,modifiedTime,webViewLink,size)",
  });
  const resp = await fetch(
    `https://www.googleapis.com/drive/v3/files?${qs.toString()}`,
    { headers: { Authorization: `Bearer ${tok}` } }
  );
  if (resp.status === 401) {
    const err = new Error(
      "Google Drive session expired. Please sign in to Google Drive again."
    );
    (err as any).status = 401;
    throw err;
  }
  if (!resp.ok) {
    throw new Error(`Google Drive API error (HTTP ${resp.status}).`);
  }
  const data = (await resp.json()) as { files?: unknown[] };
  return data.files || [];
}

export async function importGoogleDriveFile(
  accessToken: string,
  fileId: string
) {
  const tok = (accessToken || "").trim();
  const fid = (fileId || "").trim();
  if (!tok || !fid) {
    throw new Error("Missing Google Drive token or file ID.");
  }
  const headers = { Authorization: `Bearer ${tok}` };
  const metaResp = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?fields=id,name,mimeType,webViewLink`,
    { headers }
  );
  if (metaResp.status === 401) {
    const err = new Error(
      "Google Drive session expired. Please sign in again."
    );
    (err as any).status = 401;
    throw err;
  }
  if (!metaResp.ok) {
    throw new Error(
      `Could not read Google Drive file metadata (HTTP ${metaResp.status}).`
    );
  }
  const meta = (await metaResp.json()) as Record<string, any>;
  const name = String(meta.name || "Google Drive File").trim();
  const mime = String(meta.mimeType || "").toLowerCase();
  const webLink = String(
    meta.webViewLink || `https://drive.google.com/file/d/${fid}/view`
  );

  if (
    mime === "application/vnd.google-apps.document" ||
    mime === "application/vnd.google-apps.presentation"
  ) {
    const dl = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}/export?mimeType=text/plain`,
      { headers }
    );
    if (!dl.ok) throw new Error(`Drive export failed (HTTP ${dl.status}).`);
    return {
      title: name.slice(0, 120),
      source_type: "gdrive",
      source_url: webLink,
      mime_type: mime,
      content: (await dl.text()).trim().slice(0, MAX_SOURCE_CHARS),
    };
  }

  if (mime === "application/vnd.google-apps.spreadsheet") {
    const dl = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}/export?mimeType=text/csv`,
      { headers }
    );
    if (!dl.ok) throw new Error(`Drive export failed (HTTP ${dl.status}).`);
    return {
      title: name.slice(0, 120),
      source_type: "gdrive",
      source_url: webLink,
      mime_type: mime,
      content: (await dl.text()).trim().slice(0, MAX_SOURCE_CHARS),
    };
  }

  const dl = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?alt=media`,
    { headers }
  );
  if (!dl.ok) throw new Error(`Drive download failed (HTTP ${dl.status}).`);
  const parsed = extractUploadedFile(
    name,
    Buffer.from(await dl.arrayBuffer()),
    mime
  );
  return { ...parsed, source_type: "gdrive", source_url: webLink };
}
