import numpy as np
import pandas as pd
try:
    from calibration.feature_calculator import FeatureCalculator
except ImportError:
    from features.lm.feature_calculator import FeatureCalculator


_LM_PREFIXES = ("lm_ear_", "lm_headPose_", "lm_gaze_")
_REQUIRED_LM_INDICES = (
    362, 384, 385, 386, 263, 373, 374, 380,
    133, 157, 158, 159, 33, 144, 145, 153,
    4, 10, 473,
)


def _resolve_flat_coord_arrays(df: pd.DataFrame) -> dict[int, np.ndarray] | None:
    """Resolve flattened ``lm_*_{idx}_{x,y,z}`` columns into ``(N, 3)`` float64 arrays."""
    cols = set(df.columns)
    coords: dict[int, np.ndarray] = {}
    for idx in _REQUIRED_LM_INDICES:
        found = None
        for prefix in _LM_PREFIXES:
            xk = f"{prefix}{idx}_x"
            yk = f"{prefix}{idx}_y"
            zk = f"{prefix}{idx}_z"
            if xk in cols and yk in cols and zk in cols:
                found = np.column_stack(
                    (
                        df[xk].to_numpy(dtype=np.float64),
                        df[yk].to_numpy(dtype=np.float64),
                        df[zk].to_numpy(dtype=np.float64),
                    )
                )
                break
        if found is None:
            return None
        coords[idx] = found
    return coords


def _dist3d_vec(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    diff = a - b
    return np.sqrt(np.sum(diff * diff, axis=1))


def _eye_ear_vec(
    coords: dict[int, np.ndarray],
    p0: int,
    p3: int,
    p4: int,
    p5: int,
    p8: int,
    p11: int,
    p12: int,
    p13: int,
) -> np.ndarray:
    bunshi = (
        _dist3d_vec(coords[p3], coords[p13])
        + _dist3d_vec(coords[p4], coords[p12])
        + _dist3d_vec(coords[p5], coords[p11])
    )
    bunbo = _dist3d_vec(coords[p0], coords[p8]) * 3.0
    out = np.zeros_like(bunshi, dtype=np.float64)
    nonzero = bunbo != 0.0
    np.divide(bunshi, bunbo, out=out, where=nonzero)
    # Match scalar NaN propagation when numerator/denominator is NaN
    nan_mask = np.isnan(bunshi) | np.isnan(bunbo)
    out[nan_mask] = np.nan
    return out


def extract_lm_features_dataframe(
    df: pd.DataFrame,
    r_eye: float = 11.7,
) -> pd.DataFrame:
    """
    DataFrame の各行（フレーム）に対し、FeatureCalculator と同一の数式で
    EAR, まばたき判定, 頭部姿勢(Yaw/Roll/Pitch), 眼球回転角(H/V) を計算します。
    フラット化済みランドマーク列が揃っている場合は NumPy ベクトル演算で高速処理します。
    """
    df_out = df.copy()

    coords = _resolve_flat_coord_arrays(df_out)
    if coords is not None:
        left_ear = _eye_ear_vec(
            coords, p0=362, p3=384, p4=385, p5=386, p8=263, p11=373, p12=374, p13=380
        )
        right_ear = _eye_ear_vec(
            coords, p0=133, p3=157, p4=158, p5=159, p8=33, p11=144, p12=145, p13=153
        )
        avg_ear = (left_ear + right_ear) * 0.5
        is_blink = np.where(np.isfinite(avg_ear), avg_ear < 0.2, False)

        p4 = coords[4]
        p10 = coords[10]
        yaw = np.degrees(np.arctan2(p4[:, 0], p4[:, 2]))
        roll = np.degrees(np.arctan2(p10[:, 0], p10[:, 1]))
        pitch = np.degrees(np.arctan2(p4[:, 1], p4[:, 2]))

        eye_center = (coords[362] + coords[263]) * 0.5
        iris_center = coords[473]
        x_diff = iris_center[:, 0] - eye_center[:, 0]
        y_diff = iris_center[:, 1] - eye_center[:, 1]
        gaze_h = np.degrees(np.arcsin(np.clip(x_diff / r_eye, -1.0, 1.0)))
        gaze_v = np.degrees(np.arcsin(np.clip(y_diff / r_eye, -1.0, 1.0)))

        df_out["ear_left"] = left_ear
        df_out["ear_right"] = right_ear
        df_out["ear_avg"] = avg_ear
        df_out["is_blink"] = is_blink

        df_out["head_yaw"] = yaw
        df_out["head_roll"] = roll
        df_out["head_pitch"] = pitch

        df_out["gaze_h_deg"] = gaze_h
        df_out["gaze_v_deg"] = gaze_v
        return df_out

    # Fallback: 非フラット形式や部分欠損列は従来の FeatureCalculator へフォールバック
    calc = FeatureCalculator(r_eye=r_eye)

    ear_left_list, ear_right_list, ear_avg_list = [], [], []
    blink_list = []
    yaw_list, roll_list, pitch_list = [], [], []
    gaze_h_list, gaze_v_list = [], []

    records = df_out.to_dict("records")
    for row_dict in records:
        try:
            l_ear, r_ear, avg_ear = calc.calculate_instant_ear(row_dict)
            is_blink_row = bool(avg_ear < calc.ear_threshold)
            yaw_val, roll_val, pitch_val = calc.calculate_head_pose(row_dict)
            gaze_h_val, gaze_v_val = calc.calculate_eye_rotation(row_dict)
        except Exception:
            l_ear, r_ear, avg_ear = np.nan, np.nan, np.nan
            is_blink_row = False
            yaw_val, roll_val, pitch_val = np.nan, np.nan, np.nan
            gaze_h_val, gaze_v_val = np.nan, np.nan

        ear_left_list.append(l_ear)
        ear_right_list.append(r_ear)
        ear_avg_list.append(avg_ear)
        blink_list.append(is_blink_row)

        yaw_list.append(yaw_val)
        roll_list.append(roll_val)
        pitch_list.append(pitch_val)

        gaze_h_list.append(gaze_h_val)
        gaze_v_list.append(gaze_v_val)

    df_out["ear_left"] = ear_left_list
    df_out["ear_right"] = ear_right_list
    df_out["ear_avg"] = ear_avg_list
    df_out["is_blink"] = blink_list

    df_out["head_yaw"] = yaw_list
    df_out["head_roll"] = roll_list
    df_out["head_pitch"] = pitch_list

    df_out["gaze_h_deg"] = gaze_h_list
    df_out["gaze_v_deg"] = gaze_v_list

    return df_out