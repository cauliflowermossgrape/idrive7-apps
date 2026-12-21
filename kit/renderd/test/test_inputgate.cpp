// test_inputgate: the controller gate's steering-wheel part and its knob (inputgate/mgu-inputgate.cpp) on fake SOME/IP
// notifications, as the HMI gets them. The gate's own source, its files in a scratch directory.
//   g++ -std=c++14 -Iinputgate/vsomeip-include/interface/compat -DMGU_GATE_DIR='"dir"' test/test_inputgate.cpp -ldl
#include "../inputgate/mgu-inputgate.cpp"

#include <stdlib.h>
#include <vector>

namespace {
struct fake_payload : vsomeip::payload {
    std::vector<uint8_t> d;
    bool operator==(const vsomeip::payload &) override { return false; }
    vsomeip::byte_t *get_data() override { return d.data(); }
    const vsomeip::byte_t *get_data() const override { return d.data(); }
    void set_data(const vsomeip::byte_t *p, vsomeip::length_t n) override { d.assign(p, p + n); }
    void set_data(const std::vector<vsomeip::byte_t> &v) override { d = v; }
    void set_data(std::vector<vsomeip::byte_t> &&v) override { d = v; }
    vsomeip::length_t get_length() const override { return vsomeip::length_t(d.size()); }
    void set_capacity(vsomeip::length_t) override {}
    bool serialize(vsomeip::serializer *) const override { return true; }
    bool deserialize(vsomeip::deserializer *) override { return true; }
};
struct fake_message : vsomeip::message {
    uint16_t svc, evt;
    std::shared_ptr<vsomeip::payload> pl;
    vsomeip::message_t get_message() const override { return 0; }
    void set_message(vsomeip::message_t) override {}
    vsomeip::service_t get_service() const override { return svc; }
    void set_service(vsomeip::service_t s) override { svc = s; }
    vsomeip::instance_t get_instance() const override { return 1; }
    void set_instance(vsomeip::instance_t) override {}
    vsomeip::method_t get_method() const override { return evt; }
    void set_method(vsomeip::method_t m) override { evt = m; }
    vsomeip::length_t get_length() const override { return 0; }
    vsomeip::request_t get_request() const override { return 0; }
    vsomeip::client_t get_client() const override { return 0; }
    void set_client(vsomeip::client_t) override {}
    vsomeip::session_t get_session() const override { return 0; }
    void set_session(vsomeip::session_t) override {}
    vsomeip::protocol_version_t get_protocol_version() const override { return 1; }
    vsomeip::interface_version_t get_interface_version() const override { return 1; }
    void set_interface_version(vsomeip::interface_version_t) override {}
    vsomeip::message_type_e get_message_type() const override { return vsomeip::message_type_e::MT_NOTIFICATION; }
    void set_message_type(vsomeip::message_type_e) override {}
    vsomeip::return_code_e get_return_code() const override { return vsomeip::return_code_e::E_OK; }
    void set_return_code(vsomeip::return_code_e) override {}
    bool is_reliable() const override { return false; }
    void set_reliable(bool) override {}
    bool is_initial() const override { return false; }
    void set_initial(bool) override {}
    bool is_valid_crc() const override { return true; }
    void set_is_valid_crc(bool) override {}
    std::shared_ptr<vsomeip::payload> get_payload() const override { return pl; }
    void set_payload(std::shared_ptr<vsomeip::payload> p) override { pl = p; }
    bool serialize(vsomeip::serializer *) const override { return true; }
    bool deserialize(vsomeip::deserializer *) override { return true; }
};

int fails, checks;
void ok(bool c, const char *what) { checks++; if (!c) { fails++; printf("FAIL %s\n", what); } }

// what the HMI gets for this notification
std::vector<uint8_t> through(uint16_t svc, uint16_t evt, std::vector<uint8_t> d)
{
    auto m = std::make_shared<fake_message>();
    auto p = std::make_shared<fake_payload>();
    p->d = d; m->svc = svc; m->evt = evt; m->pl = p;
    std::shared_ptr<vsomeip::message> msg = m;
    filter(msg);
    return std::static_pointer_cast<fake_payload>(m->pl)->d;
}
uint8_t one(uint16_t evt, uint8_t v) { return through(SVC_WHEEL, evt, { v })[0]; }

void gate(const char *words)        // touch (or remove: null) the wheel gate's file, as mgu-renderd does
{
    if (!words) unlink(WHEEL_FILE);
    else { FILE *f = fopen(WHEEL_FILE, "w"); fputs(words, f); fclose(f); }
    usleep(60 * 1000);              // past the gate's 50 ms look-up
}

// the knob position the HMI gets for a real position (press and tilt at rest)
uint16_t knob(uint16_t pos)
{
    auto d = through(SVC_CCU, EVT_ROTARY, { 1, uint8_t(pos >> 8), uint8_t(pos), 0, 0, 0 });
    return uint16_t(d[1] << 8 | d[2]);
}

void knob_gate(bool held)           // the controller's gate file, as mgu-renderd touches it (an empty file holds all three)
{
    if (held) { FILE *f = fopen(GATE_FILE, "w"); fclose(f); }
    else unlink(GATE_FILE);
    usleep(60 * 1000);              // past the gate's 50 ms look-up
}
}  // namespace

int main()
{
    if (mkdir(MGU_GATE_DIR, 0755) && errno != EEXIST) { perror(MGU_GATE_DIR); return 2; }
    unlink(GATE_FILE);
    gate(nullptr);
    ok(one(EVT_MENU, 1) == 1 && one(EVT_STEPS, 130) == 130 && one(EVT_ROLLER_PRESS, 1) == 1, "open: the HMI gets the wheel as it is");

    gate("");
    ok(one(EVT_MENU, 1) == 0, "held: the menu button is never pressed for the HMI");
    ok(one(EVT_STEPS, 130) == STEPS_REST && one(EVT_STEPS, 120) == STEPS_REST, "held: the roller steps rest at 127");
    ok(one(EVT_ROLLER_PRESS, 1) == 0, "held: the roller press doesn't reach the HMI");
    ok(one(EVT_MENU, 3) == 3 && one(EVT_STEPS, 255) == 255 && one(EVT_ROLLER_PRESS, 3) == 3, "held: 'signal invalid' passes as it is");
    ok(one(0x8001, 1) == 1 && one(0x8004, 1) == 1 && one(0x8002, 7) == 7, "held: phone, voice and volume buttons untouched");
    auto two = through(SVC_WHEEL, EVT_STEPS, { 131, 9 });
    ok(two.size() == 2 && two[0] == STEPS_REST && two[1] == 9, "held: only the value byte changes");
    ok(through(SVC_WHEEL, EVT_MENU, {}).empty(), "an empty payload is left alone");
    // the controller's gate is a separate one: the wheel's file doesn't hold the knob
    auto ccu = through(SVC_CCU, EVT_ROTARY, { 1, 0x80, 0x05, 1, 4, 0 });
    ok(ccu[1] == 0x80 && ccu[2] == 0x05 && ccu[3] == 1 && ccu[4] == 4, "the wheel's gate leaves the iDrive controller to the HMI");

    gate("menu");
    ok(one(EVT_MENU, 1) == 0 && one(EVT_STEPS, 130) == 130 && one(EVT_ROLLER_PRESS, 1) == 1, "'menu': only the menu button held");
    gate("roller");
    ok(one(EVT_MENU, 1) == 1 && one(EVT_STEPS, 130) == STEPS_REST && one(EVT_ROLLER_PRESS, 1) == 0, "'roller': the roller's steps and press held, the menu button the HMI's");
    gate("something new");
    ok(one(EVT_MENU, 1) == 0 && one(EVT_STEPS, 130) == STEPS_REST, "words it doesn't know: all held (as empty)");

    // stale: the app stopped touching it (crashed, closed, the renderer gone)
    gate("");
    struct timespec old[2];
    clock_gettime(CLOCK_REALTIME, &old[0]); old[0].tv_sec -= 1; old[1] = old[0];
    utimensat(AT_FDCWD, WHEEL_FILE, old, 0);
    usleep(60 * 1000);
    ok(one(EVT_MENU, 1) == 1 && one(EVT_STEPS, 130) == 130, "older than 0.7 s: the HMI has the wheel back");
    // from the future (the clock set back): open
    clock_gettime(CLOCK_REALTIME, &old[0]); old[0].tv_sec += 60; old[1] = old[0];
    utimensat(AT_FDCWD, WHEEL_FILE, old, 0);
    usleep(60 * 1000);
    ok(one(EVT_MENU, 1) == 1, "a file from the future (the clock set back): open");
    // a symlink is not followed for the words
    gate(nullptr);
    if (symlink("/etc/hostname", WHEEL_FILE)) perror("symlink");
    usleep(60 * 1000);
    ok(one(EVT_STEPS, 130) == 130, "a symlink to an old file: open (its age is the target's), and no words read through it");
    gate(nullptr);

    // the knob: what the HMI gets is the real position less what the app's turns took meanwhile
    knob_gate(false);
    ok(knob(0x8000) == 0x8000 && knob(0x8001) == 0x8001, "knob open: the HMI gets the real position");
    knob_gate(true);
    ok(knob(0x8002) == 0x8001 && knob(0x8005) == 0x8001, "knob held: the HMI's position stands still");
    knob_gate(false);
    ok(knob(0x8006) == 0x8002, "knob released: the first turn after the hold reaches the HMI (one detent)");
    ok(knob(0x8007) == 0x8003, "knob released: the next one too");
    knob_gate(true);
    ok(knob(0x8005) == 0x8003, "knob held again: the HMI's position stands still");
    knob_gate(false);
    ok(knob(0x8002) == 0x8000, "knob released: the first turn is also taken backwards, three detents");
    ok(knob(0x8003) == 0x8001, "knob released: the next one too");
    knob_gate(true);
    ok(knob(0x8003) == 0x8001, "knob held a third time: no turn, the HMI stays");
    knob_gate(false);
    ok(knob(0x8003) == 0x8001, "knob released with no turn in between: the HMI stays");
    // the HMI re-centres the knob between the release and the next turn (a BACK that changes the screen): the
    // controller counts on from 0x7fff, and the first turn is one detent on from there, no jump back
    knob_gate(true);
    ok(knob(0x8008) == 0x8001, "knob held, turned on");
    knob_gate(false);
    { std::lock_guard<std::mutex> lk(g_mu); recentred(); }
    ok(knob(0x8000) == 0x8000, "re-centred after the release: the first turn one detent on from the middle");
    ok(knob(0x8001) == 0x8001, "and the next");
    knob_gate(false);

    ok(strstr(mgu_inputgate_wheel, "mgu-inputgate-wheel:") == mgu_inputgate_wheel, "the marker renderers look for");
    printf("inputgate: %d checks, %d failed\n", checks, fails);
    return fails ? 1 : 0;
}
