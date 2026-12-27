/**
 * Awarely Safety Scoring Service
 *
 * Implements automated recalculation of safety scores when approved reports change:
 * 1. Fetches all valid reports for the specified areaId.
 * 2. Executes the calculateAreaSafetyScore mathematical engine.
 * 3. Updates the target area's computed metrics in Firestore.
 * 4. Invalidates the AI summary cache for the area.
 */

import { Timestamp } from 'firebase/firestore'
import { firestoreService } from './firestore.service'
import {
  calculateAreaSafetyScore,
  DEFAULT_SCORING_CONFIG,
  type AreaScoreResult,
  type ScoringConfig,
} from '@/utils/scoring'
import type { AwarenessLevel } from '@/config/app.config'
import type { Report } from '@/types/report'

export interface RecalculationResult {
  areaId: string
  scoreResult: AreaScoreResult
  updatedAt: Timestamp
}

export function mapSafetyStateToAwareness(safetyState: AreaScoreResult['safetyState']): AwarenessLevel {
  if (safetyState === 'higher-concern') return 'quiet'
  if (safetyState === 'caution') return 'mixed'
  if (safetyState === 'generally-positive') return 'active'
  return 'unknown'
}

export const scoringService = {
  /**
   * Spark-compatible client-side display calculation from authorized approved reports.
   * Never writes to Firestore and never requires Cloud Functions.
   * Pending, rejected, flagged, archived, and demo reports are strictly excluded.
   */
  computeDisplayMetrics(
    approvedReports: Report[],
    referenceTimeMs: number = Date.now(),
    config: ScoringConfig = DEFAULT_SCORING_CONFIG,
  ): {
    scoreResult: AreaScoreResult
    awarenessLevel: AwarenessLevel
    confidenceLevel: 'high' | 'moderate' | 'low'
  } {
    const scoreResult = calculateAreaSafetyScore(approvedReports, referenceTimeMs, config)
    const confidenceLevel: 'high' | 'moderate' | 'low' =
      scoreResult.confidence === 'medium' ? 'moderate' : scoreResult.confidence
    return {
      scoreResult,
      awarenessLevel: mapSafetyStateToAwareness(scoreResult.safetyState),
      confidenceLevel,
    }
  },

  /**
   * Recalculates safety score for an area from its APPROVED, non-demo community reports.
   * Writes to areas/{areaId} — permitted exclusively for verified admins or Admin SDK.
   */
  async recalculateAreaScore(
    areaId: string,
    config: ScoringConfig = DEFAULT_SCORING_CONFIG,
  ): Promise<RecalculationResult> {
    // 1. Fetch strictly approved, privacy-sanitized community reports for this area
    const reports = await firestoreService.getPublicApprovedReportsByArea(areaId, 100)

    // 2. Run mathematical scoring engine
    const { scoreResult, awarenessLevel, confidenceLevel } = this.computeDisplayMetrics(
      reports,
      Date.now(),
      config,
    )

    const now = Timestamp.now()

    // 3. Update Area document in Firestore (strictly admin-only under Firestore Security Rules)
    await firestoreService.updateAreaComputedScore(areaId, {
      reportCount: scoreResult.reportCount,
      overallScore: scoreResult.overallScore,
      timeScores: scoreResult.timeScores,
      confidence: confidenceLevel,
      confidenceLevel,
      awarenessLevel,
      aiSummaryGeneratedAt: null,
      updatedAt: now,
    })

    return {
      areaId,
      scoreResult,
      updatedAt: now,
    }
  },
}
