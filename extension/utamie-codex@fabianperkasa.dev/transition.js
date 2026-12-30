import Clutter from 'gi://Clutter';
import St from 'gi://St';

const MOVE_MS = 380;
const FADE_MS = 200;
const MOVE = Clutter.AnimationMode.EASE_OUT_QUINT;
// Going back is shorter and has no slow end, in which things seem to be stuck.
const BACK_MS = 260;
const BACK = Clutter.AnimationMode.EASE_OUT_CUBIC;
const FADE = Clutter.AnimationMode.EASE_OUT_QUAD;

// Turns an account's panel in the list into its detail page and back. Things
// both have, such as the logo and the bars, travel from one place to the other.
//
// "source" is {panel, shared}, and "detail" is {page, panel, shared, extras}.
// "shared" maps the same names to an actor on each side. The width of "shortened",
// one of the shared labels, changes too, so its text is cut off along the way.
export class CardTransition {
    constructor({root, pages, list}) {
        this._root = root;
        this._pages = pages;
        this._list = list;
        this._settle = null;
    }

    open(source, detail) {
        const from = measure(source);
        this._start(source, detail, {
            settle: () => this._list.hide(),
            animate: () => {
                detail.page.show();
                // Forces a layout, so the new places are known before the first frame.
                detail.page.get_allocation_box();
                const to = measure(detail);

                place(detail.panel, from.panel, to.panel);
                resize(detail.panel, to.panel, to.panel, {duration: MOVE_MS, mode: MOVE});
                detail.panel.opacity = 0;
                detail.panel.ease({opacity: 255, duration: FADE_MS, mode: FADE});
                for (const [actor, there, home] of pairs(detail.shared, from, to)) {
                    const start = offset(actor, there, home);
                    const end = {translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1};
                    if (actor === detail.shortened) {
                        actor.x_align = Clutter.ActorAlign.START;
                        start.width = there.width / start.scale_x;
                        end.width = home.width;
                    }
                    actor.set(start);
                    actor.ease({...end, duration: MOVE_MS, mode: MOVE});
                }
                for (const actor of detail.extras) {
                    actor.opacity = 0;
                    actor.ease({opacity: 255, delay: MOVE_MS / 4, duration: FADE_MS, mode: FADE});
                }
                this._finishWith({height: detail.page.height, opacity: 0}, {duration: MOVE_MS, mode: MOVE});
            },
        });
    }

    // Destroys the detail page when it is done.
    close(source, detail) {
        this.finish();
        // In case that just ended the way in.
        detail.page.get_allocation_box();
        const from = measure(detail);
        this._start(source, detail, {
            settle: () => detail.page.destroy(),
            animate: () => {
                this._list.opacity = 0;
                this._list.show();
                this._list.get_allocation_box();
                const to = measure(source);

                place(detail.panel, from.panel, from.panel);
                resize(detail.panel, to.panel, from.panel, {duration: BACK_MS, mode: BACK});
                detail.panel.ease({opacity: 0, duration: BACK_MS, mode: FADE});
                for (const [actor, there, home] of pairs(detail.shared, to, from)) {
                    const end = offset(actor, there, home);
                    if (actor === detail.shortened) {
                        actor.set({x_align: Clutter.ActorAlign.START, width: home.width});
                        end.width = there.width / end.scale_x;
                    }
                    actor.ease({...end, duration: BACK_MS, mode: BACK});
                }
                for (const actor of detail.extras)
                    actor.ease({opacity: 0, duration: FADE_MS / 2, mode: FADE});
                this._finishWith({height: this._list.height, opacity: 255}, {duration: BACK_MS, mode: BACK});
            },
        });
    }

    // Jumps to the end of a running transition.
    finish() {
        this._settle?.();
    }

    // Whatever goes wrong while animating, the card ends up on the right page.
    _start(source, detail, {animate, settle}) {
        this.finish();
        const twins = Object.values(source.shared);
        const done = () => {
            if (this._settle !== done)
                return;
            this._settle = null;
            for (const actor of [this._root, this._list])
                actor.remove_all_transitions();
            this._root.set_height(-1);
            this._pages.layout_manager = new Clutter.BinLayout();
            this._pages.clip_to_allocation = false;
            this._list.set_width(-1);
            this._list.opacity = 255;
            twins.forEach(actor => (actor.opacity = 255));
            reset(detail);
            settle();
        };
        this._settle = done;

        try {
            // Each page keeps its own size while the card changes height.
            const {width} = this._pages;
            this._root.height = this._root.height;
            this._pages.layout_manager = new Clutter.FixedLayout();
            this._pages.clip_to_allocation = true;
            this._list.width = width;
            detail.page.width = width;
            // Only the travelling copy is shown.
            twins.forEach(actor => (actor.opacity = 0));
            animate();
        } catch (error) {
            console.error(error, 'Utamie: could not animate the card');
            done();
        }
    }

    // The list always has something to fade, so it marks the end. With
    // animations turned off that is right away.
    _finishWith({height, opacity}, timing) {
        this._root.ease({height, ...timing});
        this._list.ease({opacity, ...timing, onStopped: this._settle});
    }
}

function measure({panel, shared}) {
    const places = {panel: extents(panel)};
    for (const [name, actor] of Object.entries(shared))
        places[name] = extents(actor);
    return places;
}

function extents(actor) {
    if (!actor.mapped)
        return null;
    const {origin, size} = actor.get_transformed_extents();
    return {x: origin.x, y: origin.y, width: size.width, height: size.height};
}

// Shared actors that have a place on both sides.
function pairs(shared, elsewhere, here) {
    return Object.entries(shared)
        .filter(([name]) => elsewhere[name]?.width && here[name]?.width)
        .map(([name, actor]) => [actor, elsewhere[name], here[name]]);
}

// What makes an actor that sits at "home" look like it is at "place".
function offset(actor, place, home) {
    const scaleY = place.height / home.height;
    return {
        translation_x: place.x - home.x,
        translation_y: place.y - home.y,
        // Text keeps its proportions, because its box can be wider than the words.
        scale_x: actor instanceof St.Label ? scaleY : place.width / home.width,
        scale_y: scaleY,
    };
}

// The panel changes its real size instead of being scaled, so its corners stay round.
function place(panel, {x, y, width, height}, home) {
    panel.set({
        x_align: Clutter.ActorAlign.START,
        y_align: Clutter.ActorAlign.START,
        translation_x: x - home.x,
        translation_y: y - home.y,
        width,
        height,
    });
}

function resize(panel, {x, y, width, height}, home, timing) {
    panel.ease({
        translation_x: x - home.x,
        translation_y: y - home.y,
        width,
        height,
        ...timing,
    });
}

function reset({page, panel, shared, shortened, extras}) {
    page.set_width(-1);
    for (const actor of [panel, ...Object.values(shared)]) {
        actor.remove_all_transitions();
        actor.set({translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1});
    }
    for (const actor of [panel, ...extras]) {
        actor.remove_all_transitions();
        actor.opacity = 255;
    }
    shortened.set_width(-1);
    shortened.x_align = Clutter.ActorAlign.FILL;
    panel.set_size(-1, -1);
    panel.set({x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL});
}
