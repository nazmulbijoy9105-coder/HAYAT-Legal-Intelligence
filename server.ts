/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pdf = require('pdf-parse');
const mammoth = require('mammoth');

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '10mb' }));

// Initialize Gemini Client
let ai: GoogleGenAI | null = null;
const apiKey = process.env.GEMINI_API_KEY;
if (apiKey) {
  ai = new GoogleGenAI({
    apiKey: apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      }
    }
  });
} else {
  console.warn("WARNING: GEMINI_API_KEY is not defined. Legal analysis endpoints will report unavailable; no mock fallback is used.");
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseModelObject(raw: string | undefined): Record<string, any> | null {
  try {
    const parsed: unknown = JSON.parse(raw || 'null');
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// API Routes

// 1. Hybrid Search Route
// Search is deliberately unavailable until an authoritative, provenance-backed corpus is connected.
app.post('/api/search', (req, res) => {
  const { query } = req.body;
  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: 'Query string is required' });
  }
  if (query.length > 512) return res.status(413).json({ error: 'SEARCH_QUERY_TOO_LARGE', maxLength: 512 });
  return res.status(503).json({
    error: 'LEGAL_SEARCH_UNAVAILABLE',
    resultStatus: 'NOT_PRODUCED',
    corpusStatus: 'NO_VERIFIED_PRIMARY_SOURCE_CORPUS',
    sourceVerificationStatus: 'NOT_CHECKED',
    message: 'Seed fixtures and model-generated text are not searchable as legal authority. No verified primary-source corpus is connected.',
    requiresHumanReview: true
  });
});

// 2. Citation Resolver Route
// A citation string or model-generated answer is not authoritative proof of a reported case.
app.post('/api/resolve-citation', (req, res) => {
  const { citation } = req.body;
  if (typeof citation !== 'string' || !citation.trim()) return res.status(400).json({ error: 'Citation string is required' });
  return res.status(200).json({
    citation: citation.trim(), resolved: false, verificationStatus: 'UNVERIFIED',
    sourceStatus: 'NO_AUTHORITATIVE_SOURCE_CHECKED',
    error: 'No authoritative report or court source was checked; case metadata and holdings are not asserted.',
    requiresHumanReview: true
  });
});

// 3. ILRMF candidate analysis. Model output is not deterministic legal verification.
app.post('/api/analyze', async (req, res) => {
  const { facts } = req.body;
  if (typeof facts !== 'string' || !facts.trim()) return res.status(400).json({ error: 'Case facts are required' });
  if (!ai) return res.status(503).json({
    error: 'LEGAL_ANALYSIS_UNAVAILABLE', resultStatus: 'NOT_PRODUCED',
    message: 'AI analysis service unavailable; no fallback legal conclusion is generated.',
    requiresHumanReview: true
  });
  try {
    const response = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-3.5-flash',
        contents: 'Analyze these user-supplied facts as a preliminary Bangladesh-law research candidate. Do not claim that statutes are current or citations verified. Return JSON with factsSummary, issues, applicableRules, temporalAnalysis, exceptionAnalysis, applicationText, conclusionText, citationsVerified, confidenceScore and auditExplanation. Clearly state unknowns and missing facts. Facts: ' + facts,
        config: { responseMimeType: 'application/json' }
      }),
      new Promise<any>((_, reject) => setTimeout(() => reject(new Error('AI request timeout')), 10000))
    ]);
    const parsed = parseModelObject(response.text);
    const requiredTextFields = ['factsSummary', 'temporalAnalysis', 'exceptionAnalysis', 'applicationText', 'conclusionText', 'auditExplanation'];
    const requiredArrayFields = ['issues', 'applicableRules', 'citationsVerified'];
    if (!parsed || requiredTextFields.some((field) => typeof parsed[field] !== 'string') || requiredArrayFields.some((field) => !Array.isArray(parsed[field]))) {
      return res.status(502).json({ error: 'MODEL_OUTPUT_INVALID', resultStatus: 'NOT_PRODUCED', requiresHumanReview: true });
    }
    parsed.applicableRules = parsed.applicableRules.map((item: any) => isPlainObject(item)
      ? { ...item, temporalStatus: 'NOT_VERIFIED' }
      : { statement: String(item), temporalStatus: 'NOT_VERIFIED' });
    parsed.citationsVerified = parsed.citationsVerified.map((item: any) => isPlainObject(item)
      ? { ...item, verified: false, verificationStatus: 'UNVERIFIED' }
      : { citation: String(item), verified: false, verificationStatus: 'UNVERIFIED' });
    parsed.temporalAnalysis = 'NOT VERIFIED. No authoritative, date-effective legal source check was performed.';
    parsed.confidenceScore = null;
    parsed.confidenceInterpretation = 'MODEL_CONFIDENCE_IS_NOT_LEGAL_ACCURACY';
    parsed.resultStatus = 'AI_CANDIDATE_NOT_LEGALLY_VERIFIED';
    parsed.citationVerification = 'NOT_PERFORMED';
    parsed.requiresHumanReview = true;
    return res.json(parsed);
  } catch (error: any) {
    console.error('ILRMF candidate analysis failed:', error);
    return res.status(503).json({ error: 'LEGAL_ANALYSIS_UNAVAILABLE', resultStatus: 'NOT_PRODUCED', message: 'Analysis failed; no fabricated fallback conclusion was produced.', requiresHumanReview: true });
  }
});

// 3.4 Deep PDF & DOCX Document Extraction Route
// 3.4 Deep PDF & DOCX Document Extraction Route
app.post('/api/extract-text', async (req, res) => {
  const { fileBase64, fileName, fileType } = req.body;
  if (!fileBase64) {
    return res.status(400).json({ error: 'fileBase64 is required.' });
  }

  const buffer = Buffer.from(fileBase64, 'base64');
  let extractedText = '';
  let metadata: any = {
    fileName: fileName || 'unnamed_document',
    fileSize: `${(buffer.length / (1024 * 1024)).toFixed(2)} MB`,
    wordCount: 0,
    charCount: 0,
    pageCount: 1,
    paragraphCount: 0,
    extractedAt: new Date().toISOString()
  };

  try {
    const isPdf = fileType === 'pdf' || (fileName && fileName.toLowerCase().endsWith('.pdf'));
    const isDocx = fileType === 'docx' || (fileName && fileName.toLowerCase().endsWith('.docx'));

    if (isPdf) {
      const data = await pdf(buffer);
      extractedText = data.text || '';
      metadata.pageCount = data.numpages || 1;
      if (data.info) {
        metadata.info = data.info;
      }
    } else if (isDocx) {
      const result = await mammoth.extractRawText({ buffer });
      extractedText = result.value || '';
      // Estimate pages based on paragraph density
      metadata.pageCount = Math.max(1, Math.ceil(extractedText.split('\n\n').length / 12));
      if (result.messages && result.messages.length > 0) {
        metadata.warnings = result.messages.map((m: any) => m.message);
      }
    } else {
      extractedText = buffer.toString('utf-8');
      metadata.pageCount = 1;
    }

    // Compute metrics
    const cleanText = extractedText.trim();
    const words = cleanText ? cleanText.split(/\s+/) : [];
    metadata.wordCount = words.length;
    metadata.charCount = extractedText.length;
    metadata.paragraphCount = extractedText.split(/\n\s*\n/).filter(p => p.trim().length > 0).length;

    return res.json({
      success: true,
      text: extractedText,
      metadata
    });
  } catch (err: any) {
    console.error('File text extraction failed:', err);
    return res.status(500).json({ 
      success: false, 
      error: err.message || 'An error occurred during text extraction.' 
    });
  }
});

// 3.5 Real-Time Legal AI Document Extractor & Analyzer Route
app.post('/api/analyze-document', async (req, res) => {
  const { text, pdfBase64, fileName } = req.body;
  if ((!text || typeof text !== 'string' || !text.trim()) && (!pdfBase64 || typeof pdfBase64 !== 'string')) return res.status(400).json({ error: 'Either non-empty document text or PDF base64 is required.' });
  if (typeof text === 'string' && text.trim() && typeof pdfBase64 === 'string' && pdfBase64.length > 0) {
    return res.status(400).json({ error: 'MIXED_DOCUMENT_INPUTS_NOT_ALLOWED', message: 'Submit one document per request so source identity cannot be conflated.' });
  }
  if (typeof pdfBase64 === 'string' && pdfBase64.length > 9800000) return res.status(413).json({ error: 'DOCUMENT_TOO_LARGE', maxDecodedBytes: 7340032 });
  if (!ai) return res.status(503).json({
    error: 'DOCUMENT_ANALYSIS_UNAVAILABLE', resultStatus: 'NOT_PRODUCED',
    message: 'Document analysis unavailable. No case identity, judicial metadata, holding or procedural history has been invented.',
    requiresHumanReview: true
  });
  try {
    const contents: any[] = [];
    if (pdfBase64) contents.push({ inlineData: { mimeType: 'application/pdf', data: pdfBase64 } });
    contents.push({ text: 'Extract only what is actually present in this document. Use null or empty arrays for absent details. Separate verbatim/extracted text from inference. Do not invent case title, citation, court, date, judges, parties, holdings, statutes or procedural history. Return JSON with title, citation, date, courtOrAuthority, judgesOrOfficers, parties, subject, summary, actsCited, precedentsCited, ilrmf, highlights and confidenceScore. File: ' + (fileName || 'unnamed') + '\nDOCUMENT TEXT:\n' + (text || '') });
    const response = await Promise.race([
      ai.models.generateContent({ model: 'gemini-3.5-flash', contents, config: { responseMimeType: 'application/json' } }),
      new Promise<any>((_, reject) => setTimeout(() => reject(new Error('AI request timeout')), 15000))
    ]);
    const result = parseModelObject(response.text);
    if (!result) return res.status(502).json({ error: 'MODEL_OUTPUT_INVALID', resultStatus: 'NOT_PRODUCED', requiresHumanReview: true });
    const requiredTextFields = ['title', 'citation', 'date', 'courtOrAuthority', 'subject', 'summary'];
    const requiredArrayFields = ['judgesOrOfficers', 'actsCited', 'precedentsCited', 'highlights'];
    if (requiredTextFields.some((field) => !(typeof result[field] === 'string' || result[field] === null)) || requiredArrayFields.some((field) => !Array.isArray(result[field]))) {
      return res.status(502).json({ error: 'MODEL_OUTPUT_INVALID', resultStatus: 'NOT_PRODUCED', requiresHumanReview: true });
    }
    result.resultStatus = 'AI_EXTRACTION_CANDIDATE_NOT_AUTHENTICATED';
    result.sourceVerification = 'NOT_PERFORMED';
    result.requiresHumanReview = true;
    result.precedentsCited = result.precedentsCited.map((item: any) => isPlainObject(item)
      ? { ...item, verified: false, verificationStatus: 'UNVERIFIED' }
      : { citation: String(item), verified: false, verificationStatus: 'UNVERIFIED' });
    result.actsCited = result.actsCited.map((item: any) => isPlainObject(item)
      ? { ...item, temporalStatus: 'NOT_VERIFIED' }
      : { citation: String(item), temporalStatus: 'NOT_VERIFIED' });
    result.confidenceScore = null;
    result.confidenceInterpretation = 'MODEL_CONFIDENCE_IS_NOT_SOURCE_AUTHENTICITY';
    return res.json(result);
  } catch (error: any) {
    console.error('Document candidate extraction failed:', error);
    return res.status(503).json({ error: 'DOCUMENT_ANALYSIS_UNAVAILABLE', resultStatus: 'NOT_PRODUCED', message: 'Document analysis failed; no fallback case metadata or legal conclusions were generated.', requiresHumanReview: true });
  }
});

// 4. Ingestion is disabled until genuine file processing and provenance controls exist.
app.post('/api/ingest', (_req, res) => res.status(501).json({
  error: 'INGESTION_NOT_IMPLEMENTED', resultStatus: 'NOT_PRODUCED',
  message: 'The former endpoint returned simulated OCR, synthetic file hashes and fabricated scan metrics. It is disabled until real processing is implemented.'
}));

// Convert oversized JSON requests into a stable API response rather than an HTML error page.
app.use((error: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'REQUEST_BODY_TOO_LARGE', maxBytes: 10 * 1024 * 1024 });
  }
  return next(error);
});

// Serve Frontend
// Serve Frontend

// Vite dev server configuration for dev, and static file server for production
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`HAYAT Server active on http://0.0.0.0:${PORT}`);
  });
}

startServer();
