import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'apps/**/*', 'packages/**/*', 'src/**/*', '*.ts', '*.tsx', 'server.ts'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
