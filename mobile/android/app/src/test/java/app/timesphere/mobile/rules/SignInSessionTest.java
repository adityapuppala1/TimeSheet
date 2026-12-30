package app.timesphere.mobile.rules;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Set;
import org.junit.Test;

public class SignInSessionTest {

    private static final Set<Integer> NONE = Set.of();
    private final Set<String> signedIn = SignInSession.enter(Set.of(), 7, 40, false);

    @Test
    public void aFirstStartIsNew() {
        assertFalse(SignInSession.goesOn(Set.of(), 7, 40, NONE));
        assertFalse(SignInSession.goesOn(Set.of(), 7, 40, Set.of(39)));
    }

    /** "Change workspace", or Android ended the process: the task is the same. */
    @Test
    public void theSameTaskGoesOn() {
        assertTrue(SignInSession.goesOn(signedIn, 7, 40, NONE));
    }

    @Test
    public void backOutOfTheAppEndsIt() {
        Set<String> left = SignInSession.leave(signedIn, 7, 40);
        assertFalse(SignInSession.goesOn(left, 7, 40, NONE));
        assertFalse(SignInSession.goesOn(left, 7, 41, NONE));
    }

    /** Taken from the list of open apps: the next start gets a new task, and the old one is not there. */
    @Test
    public void swipedAwayEndsIt() {
        assertFalse(SignInSession.goesOn(signedIn, 7, 41, NONE));
    }

    @Test
    public void turningThePhoneOffEndsIt() {
        assertFalse(SignInSession.goesOn(signedIn, 8, 40, Set.of(40)));
    }

    /** Another app starts this one in a task of its own. Neither that nor closing it again signs the person out. */
    @Test
    public void aSecondTaskDoesNotEndIt() {
        assertTrue(SignInSession.goesOn(signedIn, 7, 41, Set.of(40)));
        Set<String> both = SignInSession.enter(signedIn, 7, 41, true);
        assertTrue(SignInSession.goesOn(both, 7, 40, NONE));
        assertTrue(SignInSession.goesOn(SignInSession.leave(both, 7, 41), 7, 40, NONE));
        assertFalse(SignInSession.goesOn(SignInSession.leave(both, 7, 40), 7, 42, NONE));
    }

    @Test
    public void aNewSessionForgetsTheOldOne() {
        Set<String> next = SignInSession.enter(signedIn, 7, 41, false);
        assertFalse(SignInSession.goesOn(next, 7, 40, NONE));
        assertTrue(SignInSession.goesOn(next, 7, 41, NONE));
    }
}
