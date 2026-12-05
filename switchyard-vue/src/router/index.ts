import { createRouter, createWebHistory } from "vue-router";
import pinia from "@/stores";
import { useAuthStore } from "@/stores/auth";
import { sanitizeRedirect } from "@/utils/authRedirect";

const authStore = useAuthStore(pinia);

const router = createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    scrollBehavior(to, from, savedPosition) {
        if (to.meta.modulePreview || (to.name === "home" && from.meta.modulePreview)) {
            if (savedPosition) return savedPosition;
            if (to.hash) return { el: to.hash, top: 100 };
            return { left: 0, top: 0, behavior: "instant" };
        }
    },
    routes: [
        {
            path: "/",
            name: "home",
            component: () => import("../components/HelloWorld.vue"),
        },
        {
            path: "/about",
            name: "about",
            // route level code-splitting
            // this generates a separate chunk (About.[hash].js) for this route
            // which is lazy-loaded when the route is visited.
            component: () => import("../views/AboutView.vue"),
        },
        {
            path: "/hump",
            name: "hump",
            component: () => import("../hump/HumpMain.vue"),
        },
        {
            path: "/hump/instancemanagement",
            name: "hump-instance-management",
            component: () => import("../views/HumpInstanceManagement.vue"),
            meta: { requiresAdmin: true },
        },
        {
            path: "/courses",
            name: "courses",
            component: () => import("../course/CourseMain.vue"),
        },
        {
            path: "/login",
            name: "login",
            component: () => import("../views/Login.vue"),
        },
        {
            path: "/userinfo",
            name: "userinfo",
            component: () => import("../views/UserInfo.vue"),
            meta: { requiresAuth: true },
        },
        {
            path: "/usermanager",
            name: "usermanager",
            redirect: "/usermanagement",
        },
        {
            path: "/usermanagement",
            name: "usermanagement",
            component: () => import("../views/UserManagement.vue"),
            meta: { requiresAdmin: true },
        },
        {
            path: "/no-permission",
            name: "no-permission",
            component: () => import("../views/NoPermission.vue"),
        },
        {
            path: "/createuser",
            name: "createuser",
            component: () => import("../views/CreateUser.vue"),
        },
        {
            path: "/hump-preview",
            name: "hump-preview",
            component: () => import("../views/ModuleGuide.vue"),
            props: { moduleKey: "hump" },
            meta: { modulePreview: true },
        },
        {
            path: "/capacity-preview",
            name: "capacity-preview",
            component: () => import("../views/CapacityPreview.vue"),
            meta: { modulePreview: true },
        },
        {
            path: "/sketchlayout-preview",
            name: "sketchlayout-preview",
            component: () => import("../views/ModuleGuide.vue"),
            props: { moduleKey: "sketchlayout" },
            meta: { modulePreview: true },
        },
        {
            path: "/capacity",
            name: "capacity",
            component: () => import("../capacity/CapacityMain.vue"),
        },
        {
            path: "/sketchlayout",
            name: "sketchlayout",
            component: () => import("../sketchlayout/SketchLayoutMain.vue"),
            meta: { requiresAuth: true },
        },
    ],
});

router.beforeEach((to) => {
    const requiresAuth = to.matched.some(
        (record) => record.meta?.requiresAuth === true,
    );
    const requiresAdmin = to.matched.some(
        (record) => record.meta?.requiresAdmin === true,
    );
    const isLoginRoute = to.path === "/login";
    const isUserInfoRoute = to.path === "/userinfo";

    authStore.hydrateFromStorage();

    if ((requiresAuth || requiresAdmin) && !authStore.isAuthenticated) {
        return {
            path: "/login",
            query: { redirect: to.fullPath },
        };
    }

    if (authStore.isAuthenticated && authStore.needsPasswordChange) {
        if (isLoginRoute) {
            return {
                path: "/userinfo",
                query: {
                    forcePasswordChange: "1",
                    redirect: sanitizeRedirect(to.query.redirect),
                },
            };
        }

        if (!isUserInfoRoute) {
            return {
                path: "/userinfo",
                query: {
                    forcePasswordChange: "1",
                    redirect: to.fullPath,
                },
            };
        }
    }

    if (requiresAdmin && !authStore.isAdmin) {
        return { path: "/no-permission" };
    }

    return true;
});

export default router;
