import numpy as np
from scipy.signal import welch


def _fill_1d_if_nan(arr: np.ndarray) -> np.ndarray:
    """Fast NumPy equivalent of pd.Series(arr).interpolate('linear').bfill().ffill().values."""
    vals = np.asarray(arr, dtype=np.float64)
    nan_mask = np.isnan(vals)
    if not nan_mask.any():
        return vals
    valid_idx = np.flatnonzero(~nan_mask)
    if len(valid_idx) == 0:
        return vals
    out = vals.copy()
    if len(valid_idx) == 1:
        out[:] = out[valid_idx[0]]
        return out
    missing_idx = np.flatnonzero(nan_mask)
    out[missing_idx] = np.interp(missing_idx, valid_idx, out[valid_idx])
    return out


def _snr_from_psd(freqs: np.ndarray, psd: np.ndarray, pulse_band_mask: np.ndarray) -> float:
    if not np.any(pulse_band_mask):
        return -99.0
    psd_band = psd[pulse_band_mask]
    if float(np.sum(psd_band)) == 0.0:
        return -99.0

    freqs_band = freqs[pulse_band_mask]
    f_hr = freqs_band[int(np.argmax(psd_band))]

    half_bw = 0.15
    signal_mask = (
        ((freqs >= f_hr - half_bw) & (freqs <= f_hr + half_bw))
        | ((freqs >= 2 * f_hr - half_bw) & (freqs <= 2 * f_hr + half_bw))
    )
    noise_mask = pulse_band_mask & (~signal_mask)

    p_signal = float(np.sum(psd[signal_mask]))
    p_noise = float(np.sum(psd[noise_mask]))

    if p_noise <= 1e-8:
        return 20.0

    return float(10.0 * np.log10(p_signal / p_noise))


def calculate_snr(bvp_signal: np.ndarray, fs: float = 50.0) -> float:
    """
    Welch法によるパワースペクトル密度(PSD)から BVP 信号の SNR [dB] を算出
    """
    valid_data = _fill_1d_if_nan(bvp_signal)
    if len(valid_data) < int(fs * 2) or not np.isfinite(valid_data).all():
        return -99.0

    freqs, psd = welch(valid_data, fs=fs, nperseg=min(len(valid_data), int(fs * 10)))
    pulse_band_mask = (freqs >= 0.75) & (freqs <= 2.5)
    return _snr_from_psd(freqs, psd, pulse_band_mask)


def calculate_snr_batch(signals_2d: np.ndarray, fs: float = 50.0) -> list[float]:
    """
    複数 ROI の BVP 信号 (N, K) に対し 2D Welch PSD を 1 回で一括計算し、各列の SNR [dB] を返す。
    """
    mat = np.asarray(signals_2d, dtype=np.float64)
    if mat.ndim != 2 or mat.shape[1] == 0:
        return []
    n_samples, n_cols = mat.shape
    if n_samples < int(fs * 2):
        return [-99.0] * n_cols

    filled = np.empty_like(mat)
    finite_cols: list[int] = []
    for c in range(n_cols):
        col_arr = _fill_1d_if_nan(mat[:, c])
        filled[:, c] = col_arr
        if np.isfinite(col_arr).all():
            finite_cols.append(c)

    results = [-99.0] * n_cols
    if not finite_cols:
        return results

    sub_mat = filled[:, finite_cols]
    freqs, psd_2d = welch(
        sub_mat, fs=fs, nperseg=min(n_samples, int(fs * 10)), axis=0
    )
    pulse_band_mask = (freqs >= 0.75) & (freqs <= 2.5)
    for idx, col_idx in enumerate(finite_cols):
        results[col_idx] = _snr_from_psd(freqs, psd_2d[:, idx], pulse_band_mask)
    return results
