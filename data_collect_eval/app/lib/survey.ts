// ============================================================
// lib/survey.ts
// Google フォーム（事後アンケート）連携および自動遷移ユーティリティ
// ============================================================

export type SurveyMode = "normal" | "custom";

/**
 * モードに応じたアンケートベースURLを取得する
 *
 * @param mode タスクモード ("normal" | "custom")
 * @returns アンケートベースURL (設定がない場合は null)
 */
function getSurveyBaseUrl(mode: SurveyMode): string | null {
  const rawUrl =
    mode === "custom"
      ? process.env.NEXT_PUBLIC_SURVEY_FORM_CUSTOM_URL
      : process.env.NEXT_PUBLIC_SURVEY_FORM_NORMAL_URL;
  const envName =
    mode === "custom"
      ? "NEXT_PUBLIC_SURVEY_FORM_CUSTOM_URL"
      : "NEXT_PUBLIC_SURVEY_FORM_NORMAL_URL";

  const baseUrl = rawUrl?.trim();
  if (!baseUrl) {
    console.warn(`⚠️ [Survey] アンケートURL (${envName}) が設定されていません`);
    return null;
  }

  return baseUrl;
}

/**
 * 被験者IDを埋め込んだ事前入力用GoogleフォームURLを生成する
 * 
 * @param subjectId 被験者ID (10桁の英数字文字列)
 * @param mode タスクモード ("normal" | "custom")
 * @returns 事前入力用GoogleフォームURL (設定がない場合は null)
 */
export function buildSurveyFormUrl(
  subjectId: string,
  mode: SurveyMode = "normal"
): string | null {
  const baseUrl = getSurveyBaseUrl(mode);
  if (!baseUrl) {
    return null;
  }

  const entryId = process.env.NEXT_PUBLIC_SURVEY_FORM_SUBJECT_ENTRY_ID?.trim();
  const cleanSubjectId = subjectId ? subjectId.trim() : "";
  if (!cleanSubjectId || !entryId) {
    return baseUrl;
  }

  // URLに既にクエリパラメータが含まれているか判定
  const separator = baseUrl.includes("?") ? "&" : "?";
  const encodedEntry = encodeURIComponent(entryId);
  const encodedValue = encodeURIComponent(cleanSubjectId);

  return `${baseUrl}${separator}${encodedEntry}=${encodedValue}`;
}

/**
 * 指定ミリ秒待機後にGoogleフォームへ同一タブでリダイレクトする
 *
 * @param subjectId 被験者ID
 * @param mode タスクモード ("normal" | "custom")
 * @param delayMs リダイレクトまでの待機時間 (ミリ秒)
 * @returns キャンセル用タイマーID (リダイレクトをスキップした場合は null)
 */
export function redirectToSurvey(
  subjectId: string,
  mode: SurveyMode = "normal",
  delayMs = 1500
): ReturnType<typeof setTimeout> | null {
  const targetUrl = buildSurveyFormUrl(subjectId, mode);
  if (!targetUrl) {
    console.warn("⚠️ [Survey] 遷移先URLが取得できなかったためリダイレクトをスキップします");
    return null;
  }

  if (typeof window === "undefined") return null;

  return setTimeout(() => {
    window.location.href = targetUrl;
  }, delayMs);
}
