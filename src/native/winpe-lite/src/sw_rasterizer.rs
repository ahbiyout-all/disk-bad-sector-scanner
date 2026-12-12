//! Pure-Rust CPU Software Rasterizer for egui 0.29 (`egui::ClippedPrimitive` + `TexturesDelta`)
//! Zero GPU / DirectX / OpenGL / WebView2 dependencies — guarantees pixel-perfect rendering on WinPE VGA/basic display.

use std::collections::BTreeMap;

#[derive(Clone)]
struct SwTexture {
    width: usize,
    height: usize,
    /// Premultiplied RGBA bytes
    pixels: Vec<[u8; 4]>,
}

impl SwTexture {
    fn from_pixels(size: [usize; 2], src_pixels: &[egui::Color32]) -> Self {
        let pixels = src_pixels.iter().map(|c| c.to_array()).collect();
        Self {
            width: size[0],
            height: size[1],
            pixels,
        }
    }

    fn patch_pixels(&mut self, pos: [usize; 2], size: [usize; 2], src_pixels: &[egui::Color32]) {
        let [px, py] = pos;
        let [pw, ph] = size;
        for y in 0..ph {
            let dy = py + y;
            if dy >= self.height {
                break;
            }
            for x in 0..pw {
                let dx = px + x;
                if dx >= self.width {
                    break;
                }
                self.pixels[dy * self.width + dx] = src_pixels[y * pw + x].to_array();
            }
        }
    }

    #[inline(always)]
    fn sample_bilinear(&self, u: f32, v: f32) -> [u8; 4] {
        if self.width == 0 || self.height == 0 {
            return [255, 255, 255, 255];
        }
        let uc = u.clamp(0.0, 1.0);
        let vc = v.clamp(0.0, 1.0);
        let fx = uc * (self.width as f32) - 0.5;
        let fy = vc * (self.height as f32) - 0.5;
        let x0 = (fx.floor() as isize).clamp(0, self.width as isize - 1) as usize;
        let y0 = (fy.floor() as isize).clamp(0, self.height as isize - 1) as usize;
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let tx = (fx - fx.floor()).clamp(0.0, 1.0);
        let ty = (fy - fy.floor()).clamp(0.0, 1.0);

        let c00 = self.pixels[y0 * self.width + x0];
        let c10 = self.pixels[y0 * self.width + x1];
        let c01 = self.pixels[y1 * self.width + x0];
        let c11 = self.pixels[y1 * self.width + x1];

        let w00 = (1.0 - tx) * (1.0 - ty);
        let w10 = tx * (1.0 - ty);
        let w01 = (1.0 - tx) * ty;
        let w11 = tx * ty;

        let blend = |i: usize| -> u8 {
            let v = c00[i] as f32 * w00
                + c10[i] as f32 * w10
                + c01[i] as f32 * w01
                + c11[i] as f32 * w11;
            v.round().clamp(0.0, 255.0) as u8
        };
        [blend(0), blend(1), blend(2), blend(3)]
    }
}

pub struct SoftwareRasterizer {
    textures: BTreeMap<egui::TextureId, SwTexture>,
    /// BGRX 32-bit pixels (`0x00RRGGBB` in little-endian u32) ready for Win32 `StretchDIBits`
    pub framebuffer: Vec<u32>,
    pub width: usize,
    pub height: usize,
}

impl SoftwareRasterizer {
    pub fn new() -> Self {
        Self {
            textures: BTreeMap::new(),
            framebuffer: Vec::new(),
            width: 0,
            height: 0,
        }
    }

    pub fn update_textures(&mut self, delta: &egui::TexturesDelta) {
        for (id, image_delta) in &delta.set {
            let (size, pixels_owned);
            let pixels_slice: &[egui::Color32] = match &image_delta.image {
                egui::ImageData::Color(color_img) => {
                    size = color_img.size;
                    &color_img.pixels
                }
                egui::ImageData::Font(font_img) => {
                    size = font_img.size;
                    pixels_owned = font_img.srgba_pixels(None).collect::<Vec<_>>();
                    &pixels_owned
                }
            };
            if let Some(pos) = image_delta.pos {
                if let Some(existing) = self.textures.get_mut(id) {
                    existing.patch_pixels(pos, size, pixels_slice);
                } else {
                    self.textures
                        .insert(*id, SwTexture::from_pixels(size, pixels_slice));
                }
            } else {
                self.textures
                    .insert(*id, SwTexture::from_pixels(size, pixels_slice));
            }
        }
        for id in &delta.free {
            self.textures.remove(id);
        }
    }

    pub fn render(
        &mut self,
        width: usize,
        height: usize,
        pixels_per_point: f32,
        clear_rgb: u32,
        primitives: &[egui::ClippedPrimitive],
    ) {
        if width == 0 || height == 0 {
            return;
        }
        let needed = width.saturating_mul(height);
        if self.framebuffer.len() != needed {
            self.framebuffer.resize(needed, clear_rgb);
        } else {
            self.framebuffer.fill(clear_rgb);
        }
        self.width = width;
        self.height = height;

        for cp in primitives {
            let cr = cp.clip_rect;
            let clip_x0 = ((cr.min.x * pixels_per_point).floor() as isize).clamp(0, width as isize)
                as usize;
            let clip_y0 = ((cr.min.y * pixels_per_point).floor() as isize)
                .clamp(0, height as isize) as usize;
            let clip_x1 = ((cr.max.x * pixels_per_point).ceil() as isize).clamp(0, width as isize)
                as usize;
            let clip_y1 = ((cr.max.y * pixels_per_point).ceil() as isize).clamp(0, height as isize)
                as usize;
            if clip_x0 >= clip_x1 || clip_y0 >= clip_y1 {
                continue;
            }

            if let egui::epaint::Primitive::Mesh(ref mesh) = cp.primitive {
                self.draw_mesh(
                    mesh,
                    pixels_per_point,
                    [clip_x0, clip_y0, clip_x1, clip_y1],
                );
            }
        }
    }

    fn draw_mesh(&mut self, mesh: &egui::epaint::Mesh, ppp: f32, clip: [usize; 4]) {
        let tex = self.textures.get(&mesh.texture_id);
        let verts = &mesh.vertices;
        let idx = &mesh.indices;
        let mut i = 0usize;
        while i + 2 < idx.len() {
            let v0 = &verts[idx[i] as usize];
            let v1 = &verts[idx[i + 1] as usize];
            let v2 = &verts[idx[i + 2] as usize];
            i += 3;

            Self::raster_triangle(
                &mut self.framebuffer,
                self.width,
                clip,
                ppp,
                tex,
                v0,
                v1,
                v2,
            );
        }
    }

    #[inline(always)]
    fn blend_premultiplied(dst: u32, sr: u8, sg: u8, sb: u8, sa: u8) -> u32 {
        if sa == 0 {
            return dst;
        }
        if sa == 255 {
            return ((sr as u32) << 16) | ((sg as u32) << 8) | (sb as u32);
        }
        let inv = (255 - sa) as u32;
        let dr = (dst >> 16) & 0xFF;
        let dg = (dst >> 8) & 0xFF;
        let db = dst & 0xFF;
        let or = (sr as u32 + (dr * inv + 127) / 255).min(255);
        let og = (sg as u32 + (dg * inv + 127) / 255).min(255);
        let ob = (sb as u32 + (db * inv + 127) / 255).min(255);
        (or << 16) | (og << 8) | ob
    }

    #[allow(clippy::too_many_arguments)]
    fn raster_triangle(
        fb: &mut [u32],
        fb_w: usize,
        clip: [usize; 4],
        ppp: f32,
        tex: Option<&SwTexture>,
        v0: &egui::epaint::Vertex,
        v1: &egui::epaint::Vertex,
        v2: &egui::epaint::Vertex,
    ) {
        let x0 = v0.pos.x * ppp;
        let y0 = v0.pos.y * ppp;
        let x1 = v1.pos.x * ppp;
        let y1 = v1.pos.y * ppp;
        let x2 = v2.pos.x * ppp;
        let y2 = v2.pos.y * ppp;

        let area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        if area.abs() < 1e-4 {
            return;
        }

        let min_x = (x0.min(x1).min(x2).floor() as isize).max(clip[0] as isize) as usize;
        let min_y = (y0.min(y1).min(y2).floor() as isize).max(clip[1] as isize) as usize;
        let max_x = ((x0.max(x1).max(x2).ceil() as isize) + 1).min(clip[2] as isize) as usize;
        let max_y = ((y0.max(y1).max(y2).ceil() as isize) + 1).min(clip[3] as isize) as usize;
        if min_x >= max_x || min_y >= max_y {
            return;
        }

        let c0 = v0.color.to_array();
        let c1 = v1.color.to_array();
        let c2 = v2.color.to_array();
        let same_color = c0 == c1 && c1 == c2;
        let white_uv = (v0.uv.x <= 0.002 && v0.uv.y <= 0.002)
            && (v1.uv.x <= 0.002 && v1.uv.y <= 0.002)
            && (v2.uv.x <= 0.002 && v2.uv.y <= 0.002);

        let inv_area = 1.0 / area;

        // Flip edge orientation sign automatically when area < 0 so both CW & CCW triangles rasterize
        let sign = if area > 0.0 { 1.0f32 } else { -1.0f32 };

        for py in min_y..max_y {
            let cy = py as f32 + 0.5;
            let row_off = py * fb_w;
            for px in min_x..max_x {
                let cx = px as f32 + 0.5;
                let e0 = ((x1 - x0) * (cy - y0) - (y1 - y0) * (cx - x0)) * sign;
                if e0 < -0.001 {
                    continue;
                }
                let e1 = ((x2 - x1) * (cy - y1) - (y2 - y1) * (cx - x1)) * sign;
                if e1 < -0.001 {
                    continue;
                }
                let e2 = ((x0 - x2) * (cy - y2) - (y0 - y2) * (cx - x2)) * sign;
                if e2 < -0.001 {
                    continue;
                }

                if same_color && white_uv {
                    fb[row_off + px] =
                        Self::blend_premultiplied(fb[row_off + px], c0[0], c0[1], c0[2], c0[3]);
                    continue;
                }

                let w0 = (e1 * sign * inv_area).clamp(0.0, 1.0);
                let w1 = (e2 * sign * inv_area).clamp(0.0, 1.0);
                let w2 = (1.0 - w0 - w1).clamp(0.0, 1.0);

                let (vr, vg, vb, va) = if same_color {
                    (c0[0], c0[1], c0[2], c0[3])
                } else {
                    (
                        (c0[0] as f32 * w0 + c1[0] as f32 * w1 + c2[0] as f32 * w2)
                            .round()
                            .clamp(0.0, 255.0) as u8,
                        (c0[1] as f32 * w0 + c1[1] as f32 * w1 + c2[1] as f32 * w2)
                            .round()
                            .clamp(0.0, 255.0) as u8,
                        (c0[2] as f32 * w0 + c1[2] as f32 * w1 + c2[2] as f32 * w2)
                            .round()
                            .clamp(0.0, 255.0) as u8,
                        (c0[3] as f32 * w0 + c1[3] as f32 * w1 + c2[3] as f32 * w2)
                            .round()
                            .clamp(0.0, 255.0) as u8,
                    )
                };

                let (sr, sg, sb, sa) = if white_uv {
                    (vr, vg, vb, va)
                } else if let Some(t) = tex {
                    let u = v0.uv.x * w0 + v1.uv.x * w1 + v2.uv.x * w2;
                    let v = v0.uv.y * w0 + v1.uv.y * w1 + v2.uv.y * w2;
                    let [tr, tg, tb, ta] = t.sample_bilinear(u, v);
                    (
                        ((tr as u16 * vr as u16 + 127) / 255) as u8,
                        ((tg as u16 * vg as u16 + 127) / 255) as u8,
                        ((tb as u16 * vb as u16 + 127) / 255) as u8,
                        ((ta as u16 * va as u16 + 127) / 255) as u8,
                    )
                } else {
                    (vr, vg, vb, va)
                };

                fb[row_off + px] = Self::blend_premultiplied(fb[row_off + px], sr, sg, sb, sa);
            }
        }
    }
}
