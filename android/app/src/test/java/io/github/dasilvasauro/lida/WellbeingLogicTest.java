package io.github.dasilvasauro.lida;

import org.junit.Test;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import static org.junit.Assert.*;

public class WellbeingLogicTest {

    @Test
    public void testTransientSystemPackagesIgnored() {
        Set<String> imes = new HashSet<>();
        imes.add("com.custom.keyboard");

        assertTrue(WellbeingLogic.isTransientSystemPackage("com.android.systemui", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("com.samsung.android.honeyboard", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("com.google.android.inputmethod.latin", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("com.custom.keyboard", imes));
        assertTrue(WellbeingLogic.isTransientSystemPackage("", imes));
        assertFalse(WellbeingLogic.isTransientSystemPackage("com.instagram.android", imes));
        assertFalse(WellbeingLogic.isTransientSystemPackage("com.zhiliaoapp.musically", imes));
    }

    @Test
    public void testDimmingProgressionAndBlock() {
        WellbeingLogic.Rule rule = new WellbeingLogic.Rule(
                "com.instagram.android",
                30,
                10,
                true,
                60,
                15,
                true
        );

        long now = 1_700_000_000_000L;
        WellbeingLogic.DimResult ok = WellbeingLogic.computeDimState(300, 300, rule, 0, now, false);
        assertEquals(WellbeingLogic.DimResult.OK, ok.state);
        assertEquals(0f, ok.alpha, 0.001f);

        WellbeingLogic.DimResult mid = WellbeingLogic.computeDimState(570, 570, rule, 0, now, false);
        assertEquals(WellbeingLogic.DimResult.DIMMING, mid.state);
        assertTrue(mid.alpha > 0.4f && mid.alpha < WellbeingLogic.MAX_DIM_ALPHA);

        WellbeingLogic.DimResult blocked = WellbeingLogic.computeDimState(600, 600, rule, 0, now, false);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, blocked.state);
        assertEquals(WellbeingLogic.MAX_DIM_ALPHA, blocked.alpha, 0.001f);

        WellbeingLogic.DimResult cd = WellbeingLogic.computeDimState(0, 0, rule, now + 60_000L, now, false);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, cd.state);
        assertEquals("cooldown", cd.reason);

        WellbeingLogic.DimResult sch = WellbeingLogic.computeDimState(0, 0, rule, 0, now, true);
        assertEquals(WellbeingLogic.DimResult.BLOCKED, sch.state);
        assertEquals("schedule", sch.reason);
    }

    @Test
    public void testOvernightScheduleAndSettingsGuard() {
        int[] mondayOnly = new int[]{1};
        assertTrue(WellbeingLogic.isInSchedule(120, 2, 23 * 60, 7 * 60, mondayOnly));
        assertFalse(WellbeingLogic.isInSchedule(600, 2, 23 * 60, 7 * 60, mondayOnly));
        assertFalse(WellbeingLogic.isInSchedule(120, 1, 23 * 60, 7 * 60, mondayOnly));
        assertFalse(WellbeingLogic.isInSchedule(120, 1, 9 * 60, 9 * 60, mondayOnly));

        assertTrue(WellbeingLogic.isSensitiveSettingsWindow("com.android.settings", "com.android.settings.accessibility.AccessibilitySettings"));
        assertTrue(WellbeingLogic.isSensitiveSettingsWindow("com.samsung.android.settings", "com.samsung.android.settings.accessibility.AccessibilitySettings"));
        assertTrue(WellbeingLogic.isSensitiveSettingsWindow("com.google.android.packageinstaller", "AnyActivity"));
        assertFalse(WellbeingLogic.isSensitiveSettingsWindow("com.android.settings", "com.android.settings.wifi.WifiSettings"));
        assertFalse(WellbeingLogic.isSensitiveSettingsWindow("com.instagram.android", "AccessibilitySettings"));
    }

    @Test
    public void testDisabledRuleIsAlwaysOk() {
        WellbeingLogic.Rule rule = new WellbeingLogic.Rule("com.example.app", 1, 1, true, 30, 15, false);
        WellbeingLogic.DimResult r = WellbeingLogic.computeDimState(999, 999, rule, 0, 1000L, true);
        assertEquals(WellbeingLogic.DimResult.OK, r.state);
        assertEquals(0f, r.alpha, 0.001f);
        assertFalse(WellbeingLogic.isTransientSystemPackage("com.example.app", Collections.emptySet()));
    }

    @Test
    public void testHardenedAdultKeywordFilterAndExemptions() {
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("xxx videos"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("https://www.pornhub.com/view"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("xvideos.com"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("eporner"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("milftoon"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("xhamster"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("Assistir porno online"));
        assertTrue(WellbeingLogic.containsBlockedAdultTerm("pornografia"));

        // Não pode gerar falso positivo em palavras normais
        assertFalse(WellbeingLogic.containsBlockedAdultTerm("forno elétrico novo"));
        assertFalse(WellbeingLogic.containsBlockedAdultTerm("reunião na sexta-feira"));
        assertFalse(WellbeingLogic.containsBlockedAdultTerm("comprar pão e leite"));

        // WhatsApp, YouTube e o próprio Lida são sempre isentos
        Set<String> imes = Collections.emptySet();
        assertTrue(WellbeingLogic.isAdultFilterExempt("com.whatsapp", imes));
        assertTrue(WellbeingLogic.isAdultFilterExempt("com.whatsapp.w4b", imes));
        assertTrue(WellbeingLogic.isAdultFilterExempt("com.google.android.youtube", imes));
        assertTrue(WellbeingLogic.isAdultFilterExempt("io.github.dasilvasauro.lida.launcher", imes));

        // Navegadores comuns NÃO são isentos
        assertFalse(WellbeingLogic.isAdultFilterExempt("com.android.chrome", imes));
        assertFalse(WellbeingLogic.isAdultFilterExempt("com.sec.android.app.sbrowser", imes));
    }

    @Test
    public void testOwnOverlayEventsIgnoredPreventingBlinkLoop() {
        String myPkg = "io.github.dasilvasauro.lida.launcher";
        // Overlays e views internas nunca podem mudar currentPkg (evita piscar e congelamento!)
        assertTrue(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "android.widget.LinearLayout", true));
        assertTrue(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "android.widget.FrameLayout", true));
        assertTrue(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "android.widget.TextView", true));
        assertTrue(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "io.github.dasilvasauro.lida.TimeControlIslandController$StageView", true));
        assertTrue(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "", true));
        // Mudanças de conteúdo dentro do próprio Lida também não devem alternar currentPkg
        assertTrue(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "io.github.dasilvasauro.lida.MainActivity", false));
        // Retorno real para uma Activity do Lida é reconhecido
        assertFalse(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "io.github.dasilvasauro.lida.MainActivity", true));
        assertFalse(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, myPkg, "io.github.dasilvasauro.lida.WidgetBindActivity", true));
        // Apps externos não são filtrados por este método
        assertFalse(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, "com.goodreads", "android.widget.LinearLayout", false));
        assertFalse(WellbeingLogic.isOwnOverlayOrNonActivityEvent(myPkg, "com.android.chrome", "org.chromium.chrome.browser.ChromeTabbedActivity", true));
    }

    @Test
    public void testGalaxyS10eStatusBarVerticalAlignment() {
        // S10e (status bar ~117px com furo de câmera, pílula 66px): centro alinhado próximo a 59.5% (70px)
        int s10eTop = WellbeingLogic.computeCompactStatusBarTopY(117, 66, 84, 6);
        assertEquals(37, s10eTop);
        // Tela comum sem furo (status bar 72px, pílula 60px): centralizado em 50% (36px)
        int stdTop = WellbeingLogic.computeCompactStatusBarTopY(72, 60, 84, 6);
        assertEquals(6, stdTop);
        // Valores seguros
        assertEquals(6, WellbeingLogic.computeCompactStatusBarTopY(0, 60, 84, 6));
    }

    @Test
    public void testBankingAndPixAppsProtectedWhileBrowsersNeverExempt() {
        Set<String> custom = new HashSet<>();
        custom.add("com.meu.banco.cooperativo");
        // Mesmo que alguém tente adicionar Chrome manualmente, navegador nunca é isento
        custom.add("com.android.chrome");

        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.btg.pactual.banking", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("br.com.btgpactual.banking", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.bradesco", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.nu.production", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.itau", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("br.com.bb.android", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.mercadopago.wallet", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.picpay", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("br.gov.meugovbr", custom));
        assertTrue(WellbeingLogic.isProtectedFinancialPackage("com.meu.banco.cooperativo", custom));

        assertFalse(WellbeingLogic.isProtectedFinancialPackage("com.android.chrome", custom));
        assertFalse(WellbeingLogic.isProtectedFinancialPackage("com.sec.android.app.sbrowser", custom));
        assertFalse(WellbeingLogic.isProtectedFinancialPackage("com.brave.browser", custom));
        assertFalse(WellbeingLogic.isProtectedFinancialPackage("org.mozilla.firefox", custom));
        assertFalse(WellbeingLogic.isProtectedFinancialPackage("com.instagram.android", custom));
    }

    @Test
    public void testAodAccidentalTouchRejection() {
        // Ponta de dedo normal deve passar
        assertFalse(WellbeingLogic.isAccidentalAodTouch(1, 24f, 0.08f, false));
        assertFalse(WellbeingLogic.isAccidentalAodTouch(1, 60f, 0.25f, false));
        // Em alguns aparelhos getSize() vem 0 ou > 1; não pode bloquear dedo válido
        assertFalse(WellbeingLogic.isAccidentalAodTouch(1, 28f, 0f, false));
        assertFalse(WellbeingLogic.isAccidentalAodTouch(1, 28f, 1.5f, false));

        // Multi-toque, palma, braço largo (touchMajorDp > 82) ou fração de área alta são rejeitados
        assertTrue(WellbeingLogic.isAccidentalAodTouch(2, 24f, 0.08f, false));
        assertTrue(WellbeingLogic.isAccidentalAodTouch(1, 24f, 0.08f, true));
        assertTrue(WellbeingLogic.isAccidentalAodTouch(1, 85f, 0.12f, false));
        assertTrue(WellbeingLogic.isAccidentalAodTouch(1, 30f, 0.35f, false));
    }
}
