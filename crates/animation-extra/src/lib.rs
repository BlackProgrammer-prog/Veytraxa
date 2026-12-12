//! Interpolate baked animation samples and compose them with the user's orbit.

#[cfg(any(test, target_arch = "wasm32"))]
fn pose(left: [f32; 2], right: [f32; 2], fraction: f32, yaw: f32, pitch: f32) -> [f32; 16] {
    let [s, c] = std::array::from_fn(|i| left[i] + (right[i] - left[i]) * fraction);
    let inverse_length = (s * s + c * c).sqrt().recip();
    let (orbit_s, orbit_c) = yaw.sin_cos();
    let sy = (s * orbit_c + c * orbit_s) * inverse_length;
    let cy = (c * orbit_c - s * orbit_s) * inverse_length;
    let (sx, cx) = pitch.sin_cos();
    [
        cy,
        sx * sy,
        -cx * sy,
        0.0,
        0.0,
        cx,
        sx,
        0.0,
        sy,
        -sx * cy,
        cx * cy,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
    ]
}

#[cfg(target_arch = "wasm32")]
thread_local! {
    static MODEL: std::cell::Cell<[f32; 16]> = const { std::cell::Cell::new([0.0; 16]) };
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn interpolate(
    ls: f32,
    lc: f32,
    rs: f32,
    rc: f32,
    fraction: f32,
    yaw: f32,
    pitch: f32,
) -> *const f32 {
    MODEL.with(|matrix| {
        matrix.set(pose([ls, lc], [rs, rc], fraction, yaw, pitch));
        matrix.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn halfway_between_baked_quadrants_is_normalized() {
        let matrix = pose([0.0, 1.0], [1.0, 0.0], 0.5, 0.0, 0.0);
        let diagonal = std::f32::consts::FRAC_1_SQRT_2;
        assert!((matrix[0] - diagonal).abs() < 1e-6);
        assert!((matrix[8] - diagonal).abs() < 1e-6);
    }
}
