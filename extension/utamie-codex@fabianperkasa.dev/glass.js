import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

const BLUR_RADIUS = 10;

// Bends the blurred desktop near the edge like a thick lens, dims bright areas
// in their own color so white text stays readable, then softly lights the edge and rounds the corners.
const GLASS_SHADER = `
uniform sampler2D tex;
uniform float width;
uniform float height;
uniform float radius;
uniform float scale;

float boxDistance(vec2 p, vec2 halfSize) {
    vec2 q = abs(p) - halfSize + radius;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

// The blur fades to transparent at the edges, so undo that fade.
vec3 backdrop(vec2 p, vec2 size) {
    vec2 inset = vec2(1.5) / size;
    vec4 c = texture2D(tex, clamp(p / size + 0.5, inset, 1.0 - inset));
    return c.rgb / max(c.a, 0.001);
}

void main() {
    vec2 size = vec2(width, height);
    vec2 halfSize = size * 0.5;
    vec2 p = cogl_tex_coord_in[0].st * size - halfSize;
    float d = boxDistance(p, halfSize);
    float depth = max(-d, 0.0);

    vec2 e = vec2(0.5, 0.0);
    vec2 slope = vec2(boxDistance(p + e.xy, halfSize) - boxDistance(p - e.xy, halfSize),
                      boxDistance(p + e.yx, halfSize) - boxDistance(p - e.yx, halfSize));
    vec2 normal = slope / max(length(slope), 0.001);

    float bezel = 1.0 - clamp(depth / (30.0 * scale), 0.0, 1.0);
    vec2 bend = normal * bezel * bezel * 72.0 * scale;
    vec3 color = vec3(backdrop(p - bend * 0.95, size).r,
                      backdrop(p - bend, size).g,
                      backdrop(p - bend * 1.05, size).b);

    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    float dimmed = 0.4 * (1.0 - exp(-luma / 0.4));
    color *= dimmed / max(luma, 0.001);
    color = clamp(mix(vec3(dimmed), color, 1.2), 0.0, 1.0);

    float facing = dot(normal, normalize(vec2(-0.45, -0.9)));
    float light = 0.6 + 0.4 * pow(abs(facing), 2.0) * (facing > 0.0 ? 1.0 : 0.6);
    color += vec3(pow(bezel, 3.0) * light * 0.16);
    color += vec3(0.05 * (1.0 - smoothstep(0.0, 0.45, cogl_tex_coord_in[0].t)));

    float alpha = 1.0 - smoothstep(-0.75, 0.75, d);
    cogl_color_out = vec4(clamp(color, 0.0, 1.0) * alpha, alpha) * cogl_color_in.a;
}`;

const GlassEffect = GObject.registerClass(
class UtamieCodexGlassEffect extends Clutter.ShaderEffect {
    _init() {
        super._init();
        this.set_shader_source(GLASS_SHADER);
    }

    setGeometry(width, height, radius, scale) {
        // GJS sends whole numbers as ints, which breaks float uniforms.
        this.set_uniform_value('width', width + 0.001);
        this.set_uniform_value('height', height + 0.001);
        this.set_uniform_value('radius', Math.min(radius * scale, width / 2, height / 2) + 0.001);
        this.set_uniform_value('scale', scale + 0.001);
    }
});

// Fills its parent without asking for space, so the content decides the size.
export const GlassBackdrop = GObject.registerClass(
class UtamieCodexGlassBackdrop extends St.Widget {
    _init(radius) {
        super._init({x_expand: true, y_expand: true, clip_to_allocation: true});
        this._radius = radius;

        // A background blur can't be masked to rounded corners on Mutter 49, so
        // blur a live clone of the windows and wallpaper behind the card.
        this._scene = new Clutter.Clone({source: global.window_group, reactive: false});
        this.add_child(this._scene);

        this._blur = new Shell.BlurEffect({
            mode: Shell.BlurMode.ACTOR,
            radius: BLUR_RADIUS,
            brightness: 1.0,
        });
        this._glass = new GlassEffect();
        // The first effect added is applied last, so the corners stay sharp.
        this.add_effect(this._glass);
        this.add_effect(this._blur);
        this.connect('notify::allocation', () => this.sync());
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    // Keeps the clone lined up with the real desktop behind the card.
    sync() {
        const [x, y] = this.get_transformed_position();
        const {width, height} = this;
        if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
            return;

        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._scene.set_position(-x, -y);
        this._scene.set_size(global.stage.width, global.stage.height);
        this._blur.radius = BLUR_RADIUS * scale;
        this._glass.setGeometry(width, height, this._radius, scale);
    }
});
