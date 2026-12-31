import Navbar from "@/components/Navbar";
import HeroSection from "@/components/HeroSection";
import HowItWorks from "@/components/HowItWorks";
import ForClients from "@/components/ForClients";
import ForWorkers from "@/components/ForWorkers";
import TrustSection from "@/components/TrustSection";
import FlowSection from "@/components/FlowSection";
import Testimonials from "@/components/Testimonials";
import FinalCTA from "@/components/FinalCTA";
import Footer from "@/components/Footer";
import StickyMobileCTA from "@/components/StickyMobileCTA";
import { Navigate, useLocation } from "react-router-dom";
import { PARAM_ORDEN_BOLD, RUTA_RETORNO_BOLD } from "@/lib/retornoBold";

const Index = () => {
  const { search } = useLocation();
  // Retorno de Bold que cae en la portada (URL de redirección por defecto de
  // Bold, o pagos iniciados antes de configurarla): se lleva al Dashboard,
  // que es donde se retoma el seguimiento del pago.
  if (new URLSearchParams(search).has(PARAM_ORDEN_BOLD)) {
    return <Navigate to={`${RUTA_RETORNO_BOLD}${search}`} replace />;
  }

  return (
    <div className="min-h-screen pb-16 md:pb-0">
      <Navbar />
      <HeroSection />
      <HowItWorks />
      <ForClients />
      <ForWorkers />
      <TrustSection />
      <FlowSection />
      <Testimonials />
      <FinalCTA />
      <Footer />
      <StickyMobileCTA />
    </div>
  );
};

export default Index;
