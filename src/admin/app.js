import brandLogo from './extensions/brand-logo.png';
import brandIcon from './extensions/brand-icon.png';
import favicon from './extensions/favicon.ico';
import { ChartPie, Earth, Feather, Discuss } from '@strapi/icons';
import { installTwoFactorLoginPrompt } from './extensions/two-factor/login-prompt';

// Newsroom brand palette (the site's pink, #eb0254).
const brand = {
  primary100: '#fdeef4',
  primary200: '#f9c3d7',
  primary500: '#f0357a',
  primary600: '#eb0254',
  primary700: '#b80042',
  buttonPrimary500: '#f0357a',
  buttonPrimary600: '#eb0254',
};

const config = {
  auth: {
    logo: brandLogo,
  },
  head: {
    favicon,
    title: 'সত্যধারা প্রতিদিন',
  },
  menu: {
    logo: brandIcon,
  },
  theme: {
    light: {
      colors: {
        ...brand,
        neutral100: '#f5f6f9',
      },
    },
    dark: {
      colors: {
        ...brand,
        primary100: '#3a0a1d',
        primary200: '#6b0d33',
        primary500: '#ff5a95',
        primary600: '#f0357a',
        primary700: '#ff86b2',
      },
    },
  },
  locales: ['bn'],
  translations: {
    en: {
      'app.components.LeftMenu.navbrand.title': 'সত্যধারা প্রতিদিন',
      'app.components.LeftMenu.navbrand.workplace': 'Newsroom',
      'Auth.form.welcome.title': 'সত্যধারা প্রতিদিন Newsroom',
      'Auth.form.welcome.subtitle': 'Sign in to the editorial dashboard',
    },
  },
  tutorials: false,
  notifications: {
    releases: false,
  },
};

export default {
  config,
  register(app) {
    // Two-factor login: code prompt on the login page, and the settings page
    // (server side: src/plugins/two-factor, src/middlewares/two-factor.ts).
    installTwoFactorLoginPrompt();
    app.addSettingsLink(
      { id: 'security', intlLabel: { id: 'two-factor.section', defaultMessage: 'Security' } },
      {
        id: 'two-factor',
        to: 'two-factor',
        intlLabel: { id: 'two-factor.link', defaultMessage: 'Two-factor login' },
        Component: () => import('./extensions/two-factor/SettingsPage'),
        permissions: [],
      },
    );

    // Newsroom widgets on the admin home page (data: src/plugins/newsroom).
    const widgets = () => import('./extensions/newsroom/widgets');
    app.widgets.register([
      {
        id: 'newsroom-stats',
        icon: ChartPie,
        title: { id: 'newsroom.widget.stats', defaultMessage: 'Newsroom at a glance' },
        component: () => widgets().then((m) => m.StatsWidget),
      },
      {
        id: 'newsroom-quick-actions',
        icon: Feather,
        title: { id: 'newsroom.widget.actions', defaultMessage: 'Write & publish' },
        link: {
          label: { id: 'newsroom.widget.actions.link', defaultMessage: 'All articles' },
          href: '/content-manager/collection-types/api::article.article?plugins[i18n][locale]=bn-BD',
        },
        component: () => widgets().then((m) => m.QuickActionsWidget),
      },
      {
        id: 'newsroom-translation',
        icon: Earth,
        title: { id: 'newsroom.widget.translation', defaultMessage: 'English edition' },
        link: {
          label: { id: 'newsroom.widget.translation.link', defaultMessage: 'English articles' },
          href: '/content-manager/collection-types/api::article.article?plugins[i18n][locale]=en',
        },
        component: () => widgets().then((m) => m.TranslationWidget),
      },
      {
        id: 'newsroom-engagement',
        icon: Discuss,
        title: { id: 'newsroom.widget.engagement', defaultMessage: 'Comments & top stories' },
        link: {
          label: { id: 'newsroom.widget.engagement.link', defaultMessage: 'Moderate' },
          href: '/plugins/comments',
        },
        component: () => widgets().then((m) => m.EngagementWidget),
      },
    ]);

    app.customFields.register({
      name: 'tag-picker',
      type: 'string',
      intlLabel: {
        id: 'global.tag-picker.label',
        defaultMessage: 'Tags',
      },
      intlDescription: {
        id: 'global.tag-picker.description',
        defaultMessage: 'Search existing tags or create new ones by typing',
      },
      components: {
        Input: async () => import('./extensions/TagPickerInput'),
      },
    });
  },
  bootstrap() {
    if (typeof document === 'undefined') {
      return;
    }

    const desiredTitle = 'সত্যধারা প্রতিদিন';
    const applyTitle = () => {
      if (document.title !== desiredTitle) {
        document.title = desiredTitle;
      }
    };

    applyTitle();

    const titleEl = document.querySelector('title');
    if (titleEl && typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(applyTitle);
      observer.observe(titleEl, { childList: true, subtree: true });
    }
  },
};
