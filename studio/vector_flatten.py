"""Flat-region palette extraction and anti-alias halo removal before VTracer."""
from __future__ import annotations

import numpy as np


def _lab(rgb: np.ndarray) -> np.ndarray:
    c = rgb.astype(np.float32) / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    m = np.array([
        [0.4124564, 0.3575761, 0.1804375],
        [0.2126729, 0.7151522, 0.0721750],
        [0.0193339, 0.1191920, 0.9503041],
    ], np.float32)
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883], np.float32)
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1).astype(np.float32)


def _flat_mask(a: np.ndarray, tol: int) -> np.ndarray:
    h, w, _ = a.shape
    p = np.pad(a, ((1, 1), (1, 1), (0, 0)), mode="edge").astype(np.int16)
    mx = p[1 : 1 + h, 1 : 1 + w].copy()
    mn = mx.copy()
    for dy in range(3):
        for dx in range(3):
            s = p[dy : dy + h, dx : dx + w]
            np.maximum(mx, s, out=mx)
            np.minimum(mn, s, out=mn)
    return (mx - mn).max(axis=2) <= tol


def _palette(a: np.ndarray, flat: np.ndarray, delta: float, min_frac: float, max_colors: int, dark_l: float = 25.0, dark_d: float = 22.0) -> np.ndarray:
    px = a[flat]
    key = (px[:, 0].astype(np.int32) << 16) | (px[:, 1].astype(np.int32) << 8) | px[:, 2].astype(np.int32)
    uk, cnt = np.unique(key, return_counts=True)
    order = np.argsort(-cnt)
    uk, cnt = uk[order], cnt[order]
    min_count = max(6, int(min_frac * key.size))
    rgb = np.stack([(uk >> 16) & 255, (uk >> 8) & 255, uk & 255], -1).astype(np.uint8)
    keep = cnt >= min_count
    rgb, cnt = rgb[keep], cnt[keep]
    lab = _lab(rgb)
    pal_idx: list[int] = []
    pal_lab = np.empty((0, 3), np.float32)
    for i in range(len(rgb)):
        if len(pal_idx) >= max_colors:
            break
        if pal_idx:
            d = np.sqrt(((pal_lab - lab[i]) ** 2).sum(1)).min()
            if d <= delta:
                continue
            if lab[i][0] < dark_l:
                dk = np.where(pal_lab[:, 0] < dark_l)[0]
                if len(dk):
                    j = dk[pal_lab[dk, 0].argmin()]
                    if np.sqrt(((pal_lab[j] - lab[i]) ** 2).sum()) <= dark_d:
                        continue
        pal_idx.append(i)
        pal_lab = np.vstack([pal_lab, lab[i][None]])
    return rgb[pal_idx] if pal_idx else rgb[:1]


def flatten_colors(im, delta: float = 5.0, flat_tol: int = 10, min_frac: float = 1.5e-5, max_colors: int = 200, iters: int = 8, tex_area: int = 0, tex_de: float = 14.0):
    """Flatten anti-alias edge halos using dominant solid flat-region palette."""
    from PIL import Image

    a = np.asarray(im.convert("RGB"), dtype=np.uint8)
    h, w, _ = a.shape
    flat = _flat_mask(a, flat_tol)
    if flat.sum() < 100:
        return im
    pal = _palette(a, flat, delta, min_frac, max_colors)
    plab = _lab(pal)

    key = (a[..., 0].astype(np.int32) << 16) | (a[..., 1].astype(np.int32) << 8) | a[..., 2].astype(np.int32)
    uk, inv = np.unique(key.ravel(), return_inverse=True)
    urgb = np.stack([(uk >> 16) & 255, (uk >> 8) & 255, uk & 255], -1).astype(np.uint8)
    ulab = _lab(urgb)
    ug = np.empty(len(uk), np.int32)
    ud = np.empty(len(uk), np.float32)
    for s in range(0, len(uk), 60000):
        d = np.sqrt(((ulab[s : s + 60000, None, :] - plab[None]) ** 2).sum(2))
        ug[s : s + 60000] = d.argmin(1)
        ud[s : s + 60000] = d.min(1)
    inv = inv.reshape(h, w)
    glob = ug[inv]
    gdist = ud[inv]

    lab = ulab[inv]
    lbl = np.where(flat & (gdist <= delta * 1.5), glob, -1).astype(np.int32)
    for _ in range(iters):
        un = lbl < 0
        if not un.any():
            break
        pl = np.pad(lbl, 1, constant_values=-1)
        best = np.full((h, w), np.inf, np.float32)
        pick = np.full((h, w), -1, np.int32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                c = pl[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                ok = un & (c >= 0)
                if not ok.any():
                    continue
                cc = np.where(ok, c, 0)
                d = np.sqrt(((lab - plab[cc]) ** 2).sum(2))
                d = np.where(ok, d, np.inf)
                better = d < best
                best = np.where(better, d, best)
                pick = np.where(better, cc, pick)
        rescue = un & (pick >= 0) & (best > 50) & (gdist < 0.35 * best)
        pick = np.where(rescue, glob, pick)
        lbl = np.where(un & (pick >= 0), pick, lbl)
    lbl = np.where(lbl < 0, glob, lbl)
    if tex_area > 0:
        lbl = _texture_cleanup(lbl, plab, tex_area, tex_de)
    return Image.fromarray(pal[lbl], "RGB")


def _texture_cleanup(lbl, plab, max_area, max_de, rounds=2):
    try:
        from scipy import ndimage as ndi
    except ImportError:
        return lbl
    st = np.ones((3, 3), bool)
    for _ in range(rounds):
        changed = 0
        for c in np.unique(lbl):
            m = lbl == c
            cc, n = ndi.label(m, structure=st)
            if n == 0:
                continue
            areas = np.bincount(cc.ravel())[1:]
            small = np.nonzero(areas < max_area)[0] + 1
            if len(small) == 0:
                continue
            objs = ndi.find_objects(cc)
            for k in small:
                sl = objs[k - 1]
                y0, y1 = max(sl[0].start - 2, 0), min(sl[0].stop + 2, lbl.shape[0])
                x0, x1 = max(sl[1].start - 2, 0), min(sl[1].stop + 2, lbl.shape[1])
                reg = cc[y0:y1, x0:x1] == k
                ring = ndi.binary_dilation(reg, structure=st, iterations=1) & ~reg
                nb = lbl[y0:y1, x0:x1][ring]
                nb = nb[nb != c]
                if nb.size == 0:
                    continue
                t = np.bincount(nb).argmax()
                if np.sqrt(((plab[c] - plab[t]) ** 2).sum()) <= max_de:
                    lbl[y0:y1, x0:x1][reg] = t
                    changed += 1
        if not changed:
            break
    return lbl
