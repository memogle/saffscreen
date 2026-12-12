import { AnalysisResponse, FilterCategories, SensitivityLevel } from '../types';

export interface AnalyzeFrameRequest {
  imageBase64: string;
  mimeType: string;
  sensitivity: SensitivityLevel;
  categories: FilterCategories;
  sourceContext: string;
}

export async function analyzeFrame(payload: AnalyzeFrameRequest): Promise<AnalysisResponse> {
  const response = await fetch('/api/analyze-frame', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = (await response.json().catch(() => ({}))) as Partial<AnalysisResponse> & {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(
      data.error || `Sunucu analizi başarısız oldu (HTTP ${response.status}).`,
    );
  }

  return {
    safe: Boolean(data.safe),
    summary: data.summary || 'Analiz tamamlandı.',
    regions: Array.isArray(data.regions) ? data.regions : [],
    elapsedMs: typeof data.elapsedMs === 'number' ? data.elapsedMs : 0,
    model: data.model || 'gemini-4-hydrogen',
  };
}
