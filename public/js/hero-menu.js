// Free roam's hero views on a phone: one point in the corner, and nothing else on the room. Tapped, it unfurls
// up the edge of the screen into the views, drawn as the tour's points are, the lowest landing where it was itself.
// Choosing one, touching the room or walking off folds it up again. Styled in css/phone.css.
//
// The buttons carry data-hero, as the numbered ones of the desktop do, so main.js flies to either in one way.

const TOO_SOON = 320;       // ms: the second half of a double tap is not a choice of the point it lands on

export class HeroMenu {
    open = false;
    _since = 0;
    _at = null;

    constructor(nav, panel) {
        this.nav = nav;
        nav.classList.add('is-menu');
        nav.addEventListener('click', (e) => {
            if (e.target.closest('.hero-menu')) return this.set(true);
            if (!e.target.closest('[data-hero]')) return;
            if (performance.now() - this._since < TOO_SOON) e.stopPropagation();
            else this.set(false);
        });
        // anywhere else: the room, the walk stick, another button
        panel.addEventListener('pointerdown', (e) => { if (this.open && !nav.contains(e.target)) this.set(false); }, true);
        panel.addEventListener('keydown', (e) => { if (this.open && e.key === 'Escape') { this.set(false); this.button.focus({ preventScroll: true }); } });
    }

    render(heroes) {
        const button = this.button = document.createElement('button');
        button.type = 'button';
        button.className = 'hero-menu';
        button.setAttribute('aria-label', 'Hero views');
        button.innerHTML = '<span class="tour-dot" aria-hidden="true"></span>';
        const list = this.list = document.createElement('ol');
        list.className = 'hero-list';
        list.style.setProperty('--n', heroes.length);
        list.append(...heroes.map((hero, i) => {
            const li = document.createElement('li'), view = document.createElement('button'), label = document.createElement('span'), dot = document.createElement('span');
            li.style.setProperty('--up', heroes.length - 1 - i);        // how many points above the corner it goes
            view.type = 'button';
            view.dataset.hero = String(i);
            label.className = 'hero-label';
            label.textContent = hero.label ?? hero.name ?? `View ${i + 1}`;
            dot.className = 'tour-dot';
            view.append(label, dot);
            li.append(view);
            return li;
        }));
        this.nav.replaceChildren(list, button);
        this._at = null;
        this.set(false);
    }

    // the view the camera went to is lit, until it is walked away from (null)
    mark(i) {
        if (i === this._at) return;             // asked every frame of a walk
        this._at = i;
        for (const view of this.list.querySelectorAll('[data-hero]')) {
            if (view.dataset.hero === String(i)) view.setAttribute('aria-current', 'true');
            else view.removeAttribute('aria-current');
        }
    }

    set(open) {
        this.open = open;
        this._since = performance.now();
        this.nav.classList.toggle('is-open', open);
        this.button.setAttribute('aria-expanded', String(open));
        this.list.inert = !open;
        this.button.inert = open;
    }
}
