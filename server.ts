/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pdf = require('pdf-parse');
const mammoth = require('mammoth');
import { SEEDED_STATUTES, SEEDED_PRECEDENTS } from './src/data/legalDb.js';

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

// Helper to calculate keyword matching score
function calculateKeywordScore(text: string, query: string): number {
  const queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  if (queryWords.length === 0) return 0;
  
  const textLower = text.toLowerCase();
  let matches = 0;
  
  for (const word of queryWords) {
    const regex = new RegExp('\\b' + word + '\\b', 'g');
    const wordMatches = textLower.match(regex);
    if (wordMatches) {
      matches += wordMatches.length;
    }
  }
  
  return (matches / queryWords.length) * 10;
}

// API Routes

// 1. Hybrid Search Route
app.post('/api/search', async (req, res) => {
  const { query, strategy = 'hybrid', weights = { keyword: 0.4, vector: 0.6 } } = req.body;
  
  if (!query || typeof query !== 'string') {
    return res.status(400).json({ error: 'Query string is required' });
  }

  try {
    let conceptExpansion = query;
    let vectorMatches: Record<string, number> = {};

    // 1. If Gemini is available, use it to expand semantic concepts and legal search terms with timeout
    if (ai) {
      try {
        const expansionResponse = await Promise.race([
          ai.models.generateContent({
            model: 'gemini-3.5-flash',
            contents: `You are the HAYAT Legal Search assistant. Translate the following user legal query into a series of optimal legal keywords, specific Bangladesh acts, section numbers, or legal concepts (e.g. "Section 302 of Penal Code", "Dowry Prohibition", "Masdar Hossain", "remand guidelines"). Format your response as a single line of expanded keywords.
            Query: "${query}"`,
            config: {
              temperature: 0.2
            }
          }),
          new Promise<any>((_, reject) => setTimeout(() => reject(new Error('Gemini API timeout')), 4000))
        ]);
        conceptExpansion = expansionResponse.text || query;
      } catch (err) {
        console.error("Gemini search expansion failed, falling back to original query:", err);
      }
    }

    // 2. Perform mock vector search scoring using legal keywords and cosine-similarity mock mapping
    const allDocs = [...SEEDED_STATUTES, ...SEEDED_PRECEDENTS];
    
    // We will simulate embeddings by computing a semantic affinity score via prompt or manual heuristics
    const searchResults = allDocs.map(doc => {
      const keywordScore = calculateKeywordScore(doc.title + ' ' + doc.subject + ' ' + doc.text + ' ' + doc.summary, query);
      const expandedScore = calculateKeywordScore(doc.text + ' ' + doc.summary, conceptExpansion);
      
      // Simulate vector score based on semantic overlap
      let vectorScore = Math.min(10, Math.max(0, (expandedScore * 0.7) + (keywordScore * 0.3)));
      if (doc.text.toLowerCase().includes(query.toLowerCase()) || doc.title.toLowerCase().includes(query.toLowerCase())) {
        vectorScore = Math.max(vectorScore, 8.5);
      }
      
      let finalScore = 0;
      if (strategy === 'keyword') {
        finalScore = keywordScore;
      } else if (strategy === 'vector') {
        finalScore = vectorScore;
      } else { // Hybrid
        finalScore = (keywordScore * weights.keyword) + (vectorScore * weights.vector);
      }

      // Convert scores to 0-100 base
      const finalScorePct = Math.round(Math.min(100, Math.max(0, finalScore * 10)));
      const keywordScorePct = Math.round(Math.min(100, Math.max(0, keywordScore * 10)));
      const vectorScorePct = Math.round(Math.min(100, Math.max(0, vectorScore * 10)));

      return {
        ...doc,
        relevanceScore: finalScorePct,
        keywordScore: keywordScorePct,
        vectorScore: vectorScorePct
      };
    })
    .filter(doc => doc.relevanceScore > 5) // filter out irrelevant docs
    .sort((a, b) => b.relevanceScore - a.relevanceScore);

    res.json({
      results: searchResults,
      conceptExpansion,
      query,
      strategy
    });
  } catch (error: any) {
    console.error("Search API error:", error);
    res.status(500).json({ error: error.message || 'Search execution failed' });
  }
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
    const parsed = JSON.parse(response.text || '{}');
    if (Array.isArray(parsed.citationsVerified)) parsed.citationsVerified = parsed.citationsVerified.map((item: any) => ({ ...item, verified: false, verificationStatus: 'UNVERIFIED' }));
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
  if (!text && !pdfBase64) return res.status(400).json({ error: 'Either document text or PDF base64 is required.' });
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
    const result = JSON.parse(response.text || '{}');
    result.resultStatus = 'AI_EXTRACTION_CANDIDATE_NOT_AUTHENTICATED';
    result.sourceVerification = 'NOT_PERFORMED';
    result.requiresHumanReview = true;
    if (Array.isArray(result.precedentsCited)) result.precedentsCited = result.precedentsCited.map((item: any) => ({ ...item, verificationStatus: 'UNVERIFIED' }));
    if (Array.isArray(result.actsCited)) result.actsCited = result.actsCited.map((item: any) => ({ ...item, temporalStatus: 'NOT_VERIFIED' }));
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
