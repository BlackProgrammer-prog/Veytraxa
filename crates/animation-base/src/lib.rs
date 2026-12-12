//! Column-major model transform shared by the browser and native tests.

#[cfg(any(test, target_arch = "wasm32"))]
fn model_transform(seconds: f32, yaw: f32, pitch: f32) -> [f32; 16] {
    let (sy, cy) = (yaw + seconds * 0.55).sin_cos();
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

/// The caller reads the 16 floats immediately from the instance's unshared memory.
/// A later call replaces the matrix at the same address.
#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn update_transform(seconds: f32, yaw: f32, pitch: f32) -> *const f32 {
    MODEL.with(|matrix| {
        matrix.set(model_transform(seconds, yaw, pitch));
        matrix.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::FRAC_PI_2;

    #[test]
    fn known_yaw_and_identity() {
        let identity = model_transform(0.0, 0.0, 0.0);
        assert_eq!(
            [identity[0], identity[5], identity[10], identity[15]],
            [1.0; 4]
        );
        let quarter_turn = model_transform(0.0, FRAC_PI_2, 0.0);
        assert!((quarter_turn[2] + 1.0).abs() < 1e-6);
        assert!((quarter_turn[8] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn animation_matches_equivalent_orbit() {
        assert_eq!(
            model_transform(2.0, 0.0, 0.2),
            model_transform(0.0, 1.1, 0.2)
        );
    }
}
