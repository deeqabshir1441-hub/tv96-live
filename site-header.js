// The install event is single-use and can arrive before the footer is parsed.
let tv96InstallPrompt;
function updateInstallButton() {
    const button = document.getElementById('installBtn');
    if (button) button.hidden = !tv96InstallPrompt;
}

window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    tv96InstallPrompt = event;
    updateInstallButton();
});

window.addEventListener('appinstalled', () => {
    tv96InstallPrompt = undefined;
    updateInstallButton();
});

document.addEventListener('DOMContentLoaded', () => {
    updateInstallButton();
    document.getElementById('installBtn')?.addEventListener('click', async () => {
        const invitation = tv96InstallPrompt;
        if (!invitation) return;
        tv96InstallPrompt = undefined;
        updateInstallButton();
        try {
            await invitation.prompt();
            await invitation.userChoice;
        } catch {
            // Wait for another browser invitation before offering installation again.
        }
    });
});

document.addEventListener('DOMContentLoaded', () => {
    const menuToggle = document.getElementById('menuToggle');
    const navMenu = document.getElementById('navMenu');
    if (!menuToggle || !navMenu || menuToggle.dataset.menuReady === 'true') return;

    // Move the same links into the existing mobile menu, never clone them.
    const socials = document.querySelector('.main-header .social-icons');
    if (socials) {
        const desktopHome = socials.parentElement;
        const mobile = window.matchMedia('(max-width: 768px)');
        const placeSocials = () => {
            if (mobile.matches) navMenu.append(socials);
            else desktopHome.prepend(socials);
        };
        mobile.addEventListener('change', placeSocials);
        placeSocials();
    }

    const standings = navMenu.querySelector('.standings-nav');
    const closeStandings = () => {
        if (standings?.open) standings.open = false;
    };
    standings?.addEventListener('focusout', event => {
        if (event.relatedTarget && !standings.contains(event.relatedTarget)) closeStandings();
    });
    window.addEventListener('pageshow', closeStandings);

    menuToggle.dataset.menuReady = 'true';
    const setMenuState = open => {
        if (!open) closeStandings();
        navMenu.classList.toggle('active', open);
        menuToggle.setAttribute('aria-expanded', String(open));
        menuToggle.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
        const icon = menuToggle.querySelector('i');
        icon?.classList.toggle('fa-bars', !open);
        icon?.classList.toggle('fa-xmark', open);
    };

    menuToggle.addEventListener('click', event => {
        event.stopPropagation();
        setMenuState(menuToggle.getAttribute('aria-expanded') !== 'true');
    });
    navMenu.querySelectorAll('a').forEach(link => link.addEventListener('click', () => setMenuState(false)));
    document.addEventListener('click', event => {
        if (!standings?.contains(event.target)) closeStandings();
        if (navMenu.classList.contains('active') && !navMenu.contains(event.target)) setMenuState(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (standings?.open) {
            closeStandings();
            standings.querySelector('summary').focus();
            return;
        }
        if (menuToggle.getAttribute('aria-expanded') !== 'true') return;
        const focusInsideMenu = navMenu.contains(document.activeElement);
        setMenuState(false);
        if (focusInsideMenu) menuToggle.focus();
    });
});

document.addEventListener('DOMContentLoaded', () => {
    const themeToggle = document.getElementById('themeToggle');
    if (!themeToggle || themeToggle.dataset.themeReady === 'true') return;

    themeToggle.dataset.themeReady = 'true';
    const updateThemeIcon = () => {
        const icon = themeToggle.querySelector('i');
        if (!icon) return;
        const light = document.body.classList.contains('light-mode');
        if (window.lucide) {
            icon.className = '';
            icon.setAttribute('data-lucide', light ? 'sun' : 'moon');
            window.lucide.createIcons();
        } else {
            icon.removeAttribute('data-lucide');
            icon.className = `fa-solid ${light ? 'fa-sun' : 'fa-moon'}`;
        }
    };

    document.body.classList.toggle('light-mode', localStorage.getItem('theme') === 'light');
    updateThemeIcon();
    themeToggle.addEventListener('click', () => {
        document.body.classList.toggle('light-mode');
        localStorage.setItem('theme', document.body.classList.contains('light-mode') ? 'light' : 'dark');
        updateThemeIcon();
    });
});
