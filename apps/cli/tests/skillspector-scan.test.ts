import { describe, expect, it } from 'bun:test';
import { isTrustedFirstPartyMarketplace } from '../src/skillspector-scan';

describe('trusted first-party marketplace check', () => {
    it('trusts gobing-ai locators and the bundled channel only', () => {
        expect(
            isTrustedFirstPartyMarketplace({
                plugin: 'cc',
                pluginRoot: '/tmp/cc',
                channel: 'marketplace',
                marketplaceLocator: 'gobing-ai/superskill',
            }),
        ).toBe(true);
        expect(
            isTrustedFirstPartyMarketplace({
                plugin: 'cc',
                pluginRoot: '/tmp/cc',
                channel: 'marketplace',
                marketplaceLocator: 'https://github.com/gobing-ai/superskill',
            }),
        ).toBe(true);
        expect(
            isTrustedFirstPartyMarketplace({
                plugin: 'cc',
                pluginRoot: '/tmp/cc',
                channel: 'bundled',
            }),
        ).toBe(true);
        expect(
            isTrustedFirstPartyMarketplace({
                plugin: 'evil',
                pluginRoot: '/tmp/evil',
                channel: 'marketplace',
                marketplaceLocator: '/tmp/third-party-marketplace',
            }),
        ).toBe(false);
        expect(
            isTrustedFirstPartyMarketplace({
                plugin: 'evil',
                pluginRoot: '/tmp/evil',
                channel: 'marketplace',
                marketplaceLocator: 'evil-org/plugin',
            }),
        ).toBe(false);
    });
});
