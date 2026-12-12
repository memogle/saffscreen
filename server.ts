import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

type SensitivityLevel = 'low' | 'medium' | 'high' | 'strict';

interface FilterCategories {
  explicit: boolean;
  swimwear: boolean;
  sensitiveSkin: boolean;
  artisticNudity: boolean;
}

interface AnalyzeFrameBody {
  imageBase64?: string;
  mimeType?: string;
  sensitivity?: SensitivityLevel;
  categories?: Partial<FilterCategories>;
  sourceContext?: string;
}

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_SENSITIVITIES = new Set<SensitivityLevel>(['low', 'medium', 'high', 'strict']);

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildFastMultiAnglePrompt(
  sensitivity: SensitivityLevel,
  categories: FilterCategories,
  sourceContext: string,
): string {
  const activeRules: string[] = [];
  if (categories.explicit) {
    activeRules.push(
      'explicit: çıplaklık, müstehcen veya açık vücut bölgeleri (her kamera açısında: yan, eğik, yakın çekim, döndürülmüş veya kısmi kadraj dahil).',
    );
  }
  if (categories.swimwear) {
    activeRules.push(
      'swimwear: mayo, bikini, iç giyim veya açık plaj kıyafeti giyen tüm vücut bölgeleri (yatan, eğik, yan profilden veya ters/döndürülmüş açılarda dahil).',
    );
  }
  if (categories.sensitiveSkin) {
    activeRules.push(
      'sensitiveSkin: açık spor kıyafeti, kısa şort, kolsuz/askılı üst veya belirgin cilt maruziyeti olan gövde/bacak alanları.',
    );
  }
  if (categories.artisticNudity) {
    activeRules.push(
      'artisticNudity: çıplak veya yarı çıplak heykeller, tablolar ve anatomik sanat figürleri.',
    );
  }

  const sensitivityRule: Record<SensitivityLevel, string> = {
    low: 'Düşük: Yalnızca açık çıplaklık ve belirgin müstehcen alanları işaretle. Normal giyimli kişileri işaretleme.',
    medium:
      'Orta: Çıplaklık, mayo/bikini ve aktifse çıplak heykel bölgelerini açı fark etmeksizin eksiksiz işaretle.',
    high: 'Yüksek: Aktif kategorilere giren mayo, bikini, açık spor giyimi, belirgin cilt alanı ve çıplak sanat figürlerini kaçırmadan işaretle.',
    strict:
      'Sıkı: Aktif kategorilerle ilişkili tüm açık giyim, plaj/spor figürleri, manken veya heykelleri koruyucu biçimde işaretle.',
  };

  return [
    'Gerçek zamanlı bölgesel görsel maskeleme dedektörüsün.',
    `Bağlam: ${sourceContext}.`,
    'ÖNEMLİ AÇI KURALI: Görüntü yatay, dikey, eğik (30°-90° döndürülmüş), ayna çevrilmiş, yakın çekim veya yan profilden olabilir. Açı ne olursa olsun görüntünün MEVCUT piksel koordinatlarına göre hassas bölgenin tam dikdörtgen kutusunu ver.',
    'Aktif kategoriler:',
    activeRules.length > 0 ? activeRules.join('\n') : 'Yok — boş liste döndür.',
    `Hassasiyet: ${sensitivityRule[sensitivity]}`,
    'Kurallar:',
    '- Koordinatlar mevcut görüntü çerçevesinde [ymin, xmin, ymax, xmax] 0..1000 tamsayı olmalıdır.',
    '- Hassas bölgeyi tam kapsayacak şekilde kutuyu biraz cömert tut (kenarları kesme), ancak tamamen güvenli arka planı kaplama.',
    '- Müstehcen/hassas içerik yoksa regions=[] ve safe=true döndür; gereksiz alarm üretme.',
    '- Türkçe çok kısa label ve 1 kısa cümle summary ver.',
  ].join('\n');
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/analyze-frame', async (req, res) => {
    const startTime = Date.now();
    try {
      const body = (req.body ?? {}) as AnalyzeFrameBody;
      const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'image/jpeg';
      const sensitivity: SensitivityLevel =
        body.sensitivity && VALID_SENSITIVITIES.has(body.sensitivity)
          ? body.sensitivity
          : 'medium';

      const categories: FilterCategories = {
        explicit: body.categories?.explicit ?? true,
        swimwear: body.categories?.swimwear ?? true,
        sensitiveSkin: body.categories?.sensitiveSkin ?? false,
        artisticNudity: body.categories?.artisticNudity ?? false,
      };

      const sourceContext =
        typeof body.sourceContext === 'string' && body.sourceContext.trim().length > 0
          ? body.sourceContext.trim().slice(0, 120)
          : 'Canlı medya karesi';

      if (!rawBase64) {
        return res.status(400).json({ error: 'Analiz edilecek görüntü verisi boş.' });
      }

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        return res.status(400).json({
          error: 'Desteklenmeyen görüntü formatı. JPEG, PNG veya WebP kullanın.',
        });
      }

      const cleanBase64 = rawBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
      if (cleanBase64.length > 8 * 1024 * 1024) {
        return res.status(413).json({ error: 'Görüntü boyutu sınırı aşıyor.' });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'Sunucuda GEMINI_API_KEY yapılandırılmamış. Ayarlar > Gizli Anahtarlar panelini kontrol edin.',
        });
      }

      const prompt = buildFastMultiAnglePrompt(sensitivity, categories, sourceContext);

      // Use gemini-3.5-flash-lite with ThinkingLevel.MINIMAL for ultra-low-latency frame detection
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              safe: { type: Type.BOOLEAN },
              summary: { type: Type.STRING },
              regions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    category: { type: Type.STRING },
                    confidence: { type: Type.NUMBER },
                    severity: { type: Type.STRING },
                    ymin: { type: Type.INTEGER },
                    xmin: { type: Type.INTEGER },
                    ymax: { type: Type.INTEGER },
                    xmax: { type: Type.INTEGER },
                  },
                  required: [
                    'label',
                    'category',
                    'confidence',
                    'severity',
                    'ymin',
                    'xmin',
                    'ymax',
                    'xmax',
                  ],
                },
              },
            },
            required: ['safe', 'summary', 'regions'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        return res.status(502).json({
          error: 'Yapay zeka yanıtı alınamadı.',
        });
      }

      const parsed = JSON.parse(rawText) as {
        safe?: boolean;
        summary?: string;
        regions?: Array<{
          label?: string;
          category?: string;
          confidence?: number;
          severity?: string;
          ymin?: number;
          xmin?: number;
          ymax?: number;
          xmax?: number;
        }>;
      };

      const normalizedRegions = Array.isArray(parsed.regions)
        ? parsed.regions
            .map((r, index) => {
              const ymin = Math.max(0, Math.min(1000, Math.round(Number(r.ymin) || 0)));
              const xmin = Math.max(0, Math.min(1000, Math.round(Number(r.xmin) || 0)));
              const ymax = Math.max(ymin + 12, Math.min(1000, Math.round(Number(r.ymax) || 0)));
              const xmax = Math.max(xmin + 12, Math.min(1000, Math.round(Number(r.xmax) || 0)));
              const confidence = Math.max(0, Math.min(1, Number(r.confidence) || 0.78));
              const severity =
                r.severity === 'high' || r.severity === 'medium' || r.severity === 'low'
                  ? r.severity
                  : 'medium';
              const category =
                r.category === 'explicit' ||
                r.category === 'swimwear' ||
                r.category === 'sensitiveSkin' ||
                r.category === 'artisticNudity'
                  ? r.category
                  : 'sensitiveSkin';

              return {
                id: `ai-${Date.now()}-${index}`,
                label:
                  typeof r.label === 'string' && r.label.trim() ? r.label.trim() : 'Hassas Bölge',
                category,
                confidence,
                severity,
                ymin,
                xmin,
                ymax,
                xmax,
              };
            })
            .filter((r) => r.ymax > r.ymin && r.xmax > r.xmin)
        : [];

      const elapsedMs = Date.now() - startTime;

      return res.json({
        safe: normalizedRegions.length === 0 ? true : Boolean(parsed.safe),
        summary:
          typeof parsed.summary === 'string' && parsed.summary.trim()
            ? parsed.summary.trim()
            : normalizedRegions.length > 0
              ? `${normalizedRegions.length} hassas bölge maskelendi.`
              : 'İçerik güvenli.',
        regions: normalizedRegions,
        elapsedMs,
        model: 'gemini-3.5-flash-lite',
      });
    } catch (error: unknown) {
      const err = error as { status?: number; message?: string };
      console.error('Analyze frame error:', err);
      const status =
        typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
      let userMessage = 'Kare analizi sırasında bir hata oluştu.';
      if (status === 400 || status === 403) {
        userMessage =
          'API anahtarı doğrulanamadı (400/403). Lütfen Ayarlar > Gizli Anahtarlar panelini kontrol edin.';
      } else if (status === 429) {
        userMessage = 'İstek kotası geçici olarak doldu (429).';
      }
      return res.status(status).json({
        error: userMessage,
        details: err?.message,
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SafEkran server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
