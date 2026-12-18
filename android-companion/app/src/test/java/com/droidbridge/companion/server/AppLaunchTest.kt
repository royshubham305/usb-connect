package com.droidbridge.companion.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLaunchTest {

    @Test fun validPackageNamesPass() {
        assertTrue(isValidLaunchPackageName("com.droidbridge.testlab"))
        assertTrue(isValidLaunchPackageName("com.example.app"))
        assertTrue(isValidLaunchPackageName("a.b"))
        assertTrue(isValidLaunchPackageName("com.example.my_app2"))
        assertTrue(isValidLaunchPackageName("org.example.deep.nested.package_name"))
        assertTrue(isValidLaunchPackageName("Com.Example.App"))
    }

    @Test fun invalidPackageNamesFail() {
        assertFalse(isValidLaunchPackageName(null))
        assertFalse(isValidLaunchPackageName(""))
        assertFalse(isValidLaunchPackageName("   "))
        assertFalse(isValidLaunchPackageName("com"))
        assertFalse(isValidLaunchPackageName(".com.example"))
        assertFalse(isValidLaunchPackageName("com.example."))
        assertFalse(isValidLaunchPackageName("com..example"))
        assertFalse(isValidLaunchPackageName("1com.example"))
        assertFalse(isValidLaunchPackageName("com.1example"))
        assertFalse(isValidLaunchPackageName("_com.example"))
        assertFalse(isValidLaunchPackageName("com.example-app"))
        assertFalse(isValidLaunchPackageName("com.example/app"))
        assertFalse(isValidLaunchPackageName("com.example:MainActivity"))
        assertFalse(isValidLaunchPackageName("com.example/.MainActivity"))
        assertFalse(isValidLaunchPackageName("com.example app"))
        assertFalse(isValidLaunchPackageName(" com.example.app"))
        assertFalse(isValidLaunchPackageName("com.example.app "))
        assertFalse(isValidLaunchPackageName("com.example.app\n"))
        assertFalse(isValidLaunchPackageName("../com.example"))
        assertFalse(isValidLaunchPackageName("*"))
        assertFalse(isValidLaunchPackageName("com.example.äpp"))
        assertFalse(isValidLaunchPackageName("com." + "a".repeat(260)))
    }

    @Test fun limiterAllowsUpToTheCapThenBlocks() {
        val limiter = LaunchRateLimiter(maxPerWindow = 30, windowMs = 60_000L)
        repeat(30) { assertTrue(limiter.tryAcquire("client@host", 1_000L)) }
        assertFalse(limiter.tryAcquire("client@host", 1_000L))
        assertFalse(limiter.tryAcquire("client@host", 30_000L))
    }

    @Test fun limiterIsPerClient() {
        val limiter = LaunchRateLimiter(maxPerWindow = 2, windowMs = 60_000L)
        assertTrue(limiter.tryAcquire("one@host", 0L))
        assertTrue(limiter.tryAcquire("one@host", 0L))
        assertFalse(limiter.tryAcquire("one@host", 0L))
        assertTrue(limiter.tryAcquire("two@host", 0L))
        assertTrue(limiter.tryAcquire("one@other", 0L))
    }

    @Test fun limiterWindowSlides() {
        val limiter = LaunchRateLimiter(maxPerWindow = 2, windowMs = 60_000L)
        assertTrue(limiter.tryAcquire("client@host", 0L))
        assertTrue(limiter.tryAcquire("client@host", 30_000L))
        assertFalse(limiter.tryAcquire("client@host", 59_999L))
        // The first hit is a full window old now, so one slot frees up.
        assertTrue(limiter.tryAcquire("client@host", 60_000L))
        assertFalse(limiter.tryAcquire("client@host", 60_000L))
        // Then the second hit ages out as well.
        assertTrue(limiter.tryAcquire("client@host", 90_000L))
    }

    @Test fun rejectedAttemptsDoNotExtendTheWait() {
        val limiter = LaunchRateLimiter(maxPerWindow = 1, windowMs = 60_000L)
        assertTrue(limiter.tryAcquire("client@host", 0L))
        assertFalse(limiter.tryAcquire("client@host", 59_000L))
        assertTrue(limiter.tryAcquire("client@host", 60_000L))
    }

    @Test fun limiterDefaultsMatchTheRouteLimit() {
        assertEquals(30, LaunchRateLimiter.DEFAULT_MAX_LAUNCHES_PER_MINUTE)
        assertEquals(60_000L, LaunchRateLimiter.DEFAULT_WINDOW_MS)
        val limiter = LaunchRateLimiter()
        repeat(30) { assertTrue(limiter.tryAcquire("client@host", 5_000L)) }
        assertFalse(limiter.tryAcquire("client@host", 5_000L))
    }

    @Test fun limiterRejectsBadConfiguration() {
        assertThrows(IllegalArgumentException::class.java) {
            LaunchRateLimiter(maxPerWindow = 0)
        }
        assertThrows(IllegalArgumentException::class.java) {
            LaunchRateLimiter(windowMs = 0L)
        }
    }
}
